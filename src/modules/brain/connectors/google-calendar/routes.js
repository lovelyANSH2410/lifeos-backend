import { sendSuccess, sendError } from '../../../../utils/response.util.js';
import {
  getCalendarLinkStatus, startCalendarLink, receiveCalendarAuthorization, finishCalendarLink, disconnectCalendar
} from './oauth.js';

function endpoint(handler) {
  return async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      await handler(req, res);
    } catch (error) {
      if (error.status === 400) return sendError(res, error.message, 400);
      return sendError(res, 'The Google Calendar connection could not be updated.', 500);
    }
  };
}

export const calendarStatus = endpoint(async (req, res) =>
  sendSuccess(res, { status: await getCalendarLinkStatus(req.user.id) }));

export const calendarStart = endpoint(async (req, res) =>
  sendSuccess(res, { url: await startCalendarLink(req.user.id) }));

export const calendarCallback = endpoint(async (req, res) => {
  res.set('Referrer-Policy', 'no-referrer');
  const url = await receiveCalendarAuthorization(req.query);
  if (!url) return sendError(res, 'Google Calendar has not been configured.', 503);
  res.redirect(303, url);
});

export const calendarFinish = endpoint(async (req, res) => {
  await finishCalendarLink(req.user.id, req.body?.ticket);
  return sendSuccess(res, { status: 'connected' });
});

export const calendarDisconnect = endpoint(async (req, res) =>
  sendSuccess(res, { status: 'disconnected', googleRevoked: await disconnectCalendar(req.user.id) }));
