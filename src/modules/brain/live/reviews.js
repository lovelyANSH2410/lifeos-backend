const reviewSessions = new Map();

export function canConfirmLiveAction(action) {
  return !action.liveSessionId || reviewSessions.get(action.liveSessionId)?.pending.has(String(action._id)) === true;
}

export function publishLiveActionResult(sessionId, action) {
  const session = reviewSessions.get(sessionId);
  if (!session) return;
  session.pending.delete(action.id);
  session.publish(action);
}

export function openLiveReviews(sessionId, { publish, cancelPending }) {
  const pending = new Set();
  reviewSessions.set(sessionId, { pending, publish });
  let cleanup = Promise.resolve();

  function invalidate() {
    const ids = [...pending];
    pending.clear();
    if (ids.length) {
      const cancellation = cancelPending(ids).then(actions => actions.forEach(publish));
      cleanup = Promise.allSettled([cleanup, cancellation]);
    }
    return cleanup;
  }

  return {
    register(id) { if (reviewSessions.has(sessionId)) pending.add(id); },
    invalidate,
    close() {
      reviewSessions.delete(sessionId);
      return invalidate();
    }
  };
}
