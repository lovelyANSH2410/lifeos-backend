import WebSocket from 'ws';
import { LIMITS } from '../brain.config.js';
import { newLiveTurn } from './tools.js';

const endpoint = 'wss://api.fish.audio/v1/realtime?model=realtime-1-mini';
export const liveSecondsLimit = 10 * 60;
export const fishCostPerSecond = 1.20 / 3600;

export function connectFish({ apiKey, emit, onSession, onActivity, onFailure, onInterrupt, instructions, tools,
  connect = (url, options) => new WebSocket(url, options) }) {
  const socket = connect(endpoint, { headers: { Authorization: `Bearer ${apiKey}` },
    maxPayload: 240 * 1024, handshakeTimeout: 8_000 });
  const calls = new Set();
  const responses = new Map();
  const turns = new Map();
  let turn = null;
  let ready = false;
  let created = false;
  let stopped = false;
  let speechActive = false;
  let responseInProgress = false;
  let cancellation = 0;
  const send = event => {
    if (stopped || socket.readyState !== WebSocket.OPEN) return;
    if (socket.bufferedAmount > 96 * 1024) return onFailure('The voice connection could not keep up.');
    socket.send(JSON.stringify(event));
  };

  socket.on('unexpected-response', (_request, response) => {
    const messages = {
      401: 'Fish Audio rejected the API key. Check the backend key and restart it.',
      402: 'Fish Audio has insufficient credit or reached the key’s spend limit.',
      403: 'The Fish Audio key needs Realtime access.',
      429: 'Fish Audio is at the account’s call limit. Try again shortly.',
      503: 'Fish Audio is temporarily unavailable. Try again shortly.'
    };
    response.resume();
    if (!stopped) onFailure(messages[response.statusCode] ?? 'Fish Audio could not connect.');
  });
  socket.on('error', () => { if (!stopped) onFailure('Fish Audio could not connect. Check setup and try again.'); });
  socket.on('close', () => { if (!stopped) onFailure('Fish Audio disconnected. You can continue in Chat.'); });
  socket.on('message', raw => {
    if (stopped) return;
    let event;
    try { event = JSON.parse(raw.toString()); }
    catch { return onFailure('Fish Audio sent an unreadable event.'); }
    void handle(event).catch(() => {
      if (!stopped) onFailure('Fish Audio could not finish this call.');
    });
  });

  function interruptTurn() {
    turn?.signalController.abort();
    for (const response of responses.values()) response.cancelled = true;
    onInterrupt();
  }

  async function handle(event) {
    if (event.type === 'session.created' && !created) {
      created = true;
      onSession();
      send({ type: 'session.update', session: {
        type: 'realtime', instructions, tool_choice: 'auto',
        tools: tools.declarations.map(tool => ({ type: 'function', ...tool })),
        output_modalities: ['audio'],
        audio: {
          input: { format: { type: 'audio/pcm', rate: 24000 },
            turn_detection: { type: 'semantic_vad', interrupt_response: true }, transcription: { language: 'en' } },
          output: { format: { type: 'audio/pcm', rate: 24000 } }
        },
        fish: { language: 'en', include_reasoning: false }
      } });
      return;
    }
    if (event.type === 'error') {
      // A manual cancel can race with Fish completing the response.
      if (!/^lifeos_cancel_[0-9]+$/.test(event.error?.event_id ?? '')) onFailure('Fish Audio ended the call. Check setup or try again.');
      return;
    }
    if (created && !ready && event.type === 'session.updated') {
      ready = true;
      emit({ type: 'ready' });
      return;
    }
    if (!ready) return;
    switch (event.type) {
      case 'input_audio_buffer.speech_started':
        speechActive = true;
        interruptTurn();
        onActivity();
        emit({ type: 'listening', interrupt: true });
        break;
      case 'input_audio_buffer.speech_stopped':
        speechActive = false;
        onActivity();
        emit({ type: 'thinking' });
        break;
      case 'input_audio_buffer.committed':
        if (typeof event.item_id !== 'string' || turns.has(event.item_id)) break;
        if (turns.size >= 20) return onFailure('This Live call reached its turn limit.');
        turn = newLiveTurn();
        turns.set(event.item_id, turn);
        break;
      case 'conversation.item.input_audio_transcription.completed': {
        const spoken = turns.get(event.item_id);
        if (spoken && typeof event.transcript === 'string') spoken.transcript = event.transcript.trim().slice(0, 800);
        break;
      }
      case 'response.created':
        if (typeof event.response?.id === 'string') {
          responseInProgress = true;
          responses.set(event.response.id, { turn, text: '', cancelled: speechActive });
        }
        break;
      case 'response.output_audio.delta': {
        const response = responses.get(event.response_id);
        if (response && !response.cancelled && typeof event.delta === 'string' && event.delta.length <= 36_000
            && /^[A-Za-z0-9+/]+={0,2}$/.test(event.delta)) {
          onActivity();
          emit({ type: 'audio', audio: event.delta });
        }
        break;
      }
      case 'response.output_audio_transcript.delta': {
        const response = responses.get(event.response_id);
        if (response && !response.cancelled && typeof event.delta === 'string') {
          response.text = (response.text + event.delta).slice(0, 1200);
        }
        break;
      }
      case 'response.function_call_arguments.done': {
        const response = event.response_id ? responses.get(event.response_id) : responses.values().next().value;
        if (!/^[a-zA-Z0-9_-]{1,120}$/.test(event.call_id || '') || calls.has(event.call_id)) break;
        if (calls.size >= LIMITS.maxToolCallsPerTurn * 6) return onFailure('This Live call reached its tool-call limit.');
        calls.add(event.call_id);
        let output = { error: 'The caller interrupted this request.' };
        if (!speechActive && response && !response.cancelled) {
          output = await tools.call(event.name, event.arguments, response.turn);
          if (response.cancelled) output = { error: 'The caller interrupted this request.' };
        }
        send({ type: 'conversation.item.create', item: {
          type: 'function_call_output', call_id: event.call_id, output: JSON.stringify(output)
        } });
        break;
      }
      case 'response.done': {
        const response = responses.get(event.response?.id);
        responses.delete(event.response?.id);
        responseInProgress = responses.size > 0;
        if (event.response?.status === 'failed') return onFailure('Fish Audio could not finish the reply. You can continue in Chat.');
        const hasTools = event.response?.output?.some(item => item.type === 'function_call');
        if (event.response?.status === 'completed' && response?.turn && !response.cancelled) {
          if (response.text.trim()) response.turn.replies.push(response.text.trim());
          if (!hasTools) response.turn.completed = true;
        }
        if (!speechActive && !hasTools && !responseInProgress) emit({ type: 'listening' });
        break;
      }
    }
  }

  return {
    append(audio) {
      if (ready) send({ type: 'input_audio_buffer.append', audio: audio.toString('base64') });
    },
    observeAction(action) {
      if (!ready || !['executed', 'cancelled', 'failed'].includes(action.status)) return;
      send({ type: 'conversation.item.create', item: {
        type: 'message', role: 'system', content: [{
          type: 'input_text', text: `Verified LifeOS action status: ${action.name} is ${action.status}.`
        }]
      } });
    },
    interrupt() {
      interruptTurn();
      if (ready && responseInProgress) send({ type: 'response.cancel', event_id: `lifeos_cancel_${++cancellation}` });
    },
    close() {
      stopped = true;
      const uncertain = !created && socket.readyState === WebSocket.OPEN;
      socket.terminate();
      for (const item of turns.values()) item.signalController.abort();
      return { uncertain, turns: [...turns.values()].filter(item => item.transcript || item.replies.length || item.tools.length) };
    }
  };
}
