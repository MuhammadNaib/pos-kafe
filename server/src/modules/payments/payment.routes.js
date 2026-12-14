import { Router } from 'express';
import HttpError from '../../utils/HttpError.js';
import { isValidSignature } from '../../lib/midtrans-signature.js';
import * as orderService from '../orders/order.service.js';

const router = Router();


router.post('/midtrans', async (req, res) => {

    if (!isValidSignature(req.body ?? {}, process.env.MIDTRANS_SIGNATURE_KEY)) {
        throw new HttpError(403, 'Signature tidak valid');
    }

    await orderService.handleMidtransNotification(req.body);
    res.json({ message: 'OK' });
});

export default router;