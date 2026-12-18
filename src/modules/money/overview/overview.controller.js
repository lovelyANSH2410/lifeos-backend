import { sendSuccess, sendValidationError } from '../../../utils/response.util.js';
import { getMoneyOverview } from './overview.service.js';
import logger from '../../../utils/logger.util.js';

export const getMonthlyOverview = async (req, res, next) => {
  try {
    const { month } = req.query;
    if (!month) {
      return sendValidationError(res, [{ field: 'month', message: 'Month parameter is required (format: YYYY-MM)' }]);
    }
    if (!/^\d{4}-\d{2}$/.test(month)) {
      return sendValidationError(res, [{ field: 'month', message: 'Month must be in YYYY-MM format' }]);
    }
    const overview = await getMoneyOverview(req.user.id, month);
    return sendSuccess(res, overview, 'Monthly overview retrieved successfully');
  } catch (error) {
    logger.error(`Get monthly overview controller error: ${error.message}`);
    next(error);
  }
};
