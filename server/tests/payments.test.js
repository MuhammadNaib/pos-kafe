import { beforeEach, describe, expect, it, vi } from 'vitest';
import prisma from '../src/lib/prisma.js';
import HttpError from '../src/utils/HttpError.js';
import { createQrisCharge } from '../src/lib/midtrans.js';
import { loginAs } from './helpers/agent.js';

vi.mock('../src/lib/midtrans.js', async (importOriginal) => {
    const asli = await importOriginal();
    return {
        ...asli,
        createQrisCharge: vi.fn(),
        getTransactionStatus: vi.fn(),
        cancelTransaction: vi.fn(),
    };
});

const QR_URL = 'https://api.sandbox.midtrans.com/v2/qris/tes/qr-code';
const KEDALUWARSA = new Date('2026-11-11T15:30:00.000Z');

let kasir;
let americano;
let kopiSusu;

beforeEach(async () => {
    vi.clearAllMocks();
    vi.mocked(createQrisCharge).mockResolvedValue({ qrUrl: QR_URL, expiresAt: KEDALUWARSA });

    kasir = await loginAs('CASHIER');
    const kopi = await prisma.category.create({ data: { name: 'Kopi' } });
    americano = await prisma.menu.create({
        data: { name: 'Americano', price: 18000, stock: 50, minStock: 5, categoryId: kopi.id },
    });
    kopiSusu = await prisma.menu.create({
        data: { name: 'Kopi Susu Aren', price: 22000, stock: 50, minStock: 5, categoryId: kopi.id },
    });
});

function pesanQris(body = {}) {
    return kasir.post('/api/orders').send({
        items: [
            { menuId: americano.id, quantity: 2 },
            { menuId: kopiSusu.id, quantity: 1 },
        ],
        paymentMethod: 'QRIS',
        ...body,
    });
}

describe('POST /api/orders dengan QRIS', () => {
    it('membuat pesanan UNPAID beserta QR dari Midtrans', async () => {
        const res = await pesanQris();

        expect(res.status).toBe(201);
        expect(res.body).toMatchObject({
            code: expect.stringMatching(/^KS-\d{6}$/),
            paymentMethod: 'QRIS',
            paymentStatus: 'UNPAID',
            total: 58000,
            cashPaid: null,
            change: null,
            qrUrl: QR_URL,
            expiresAt: '2026-11-11T15:30:00.000Z',
        });
    });

    it('meminta QR ke Midtrans dengan paymentRef unik, total dari database, dan masa berlaku 10 menit', async () => {
        const res = await pesanQris();

        expect(createQrisCharge).toHaveBeenCalledTimes(1);
        expect(createQrisCharge).toHaveBeenCalledWith({
            orderId: expect.stringMatching(new RegExp(`^${res.body.code}-[a-z0-9]+$`)),
            grossAmount: 58000,
            expiryMinutes: 10,
        });

        const tersimpan = await prisma.order.findUnique({ where: { id: res.body.id } });
        expect(tersimpan.paymentRef).toBe(vi.mocked(createQrisCharge).mock.calls[0][0].orderId);
        expect(tersimpan.qrUrl).toBe(QR_URL);
    });

    it('mengabaikan cashPaid yang ikut terkirim', async () => {
        const res = await pesanQris({ cashPaid: 100000 });

        expect(res.status).toBe(201);
        expect(res.body.cashPaid).toBeNull();
        expect(res.body.change).toBeNull();
    });

    it('bila Midtrans gagal: 502 dan pesanan tidak menggantung sebagai UNPAID', async () => {
        vi.mocked(createQrisCharge).mockRejectedValue(new HttpError(502, 'Gagal menghubungi Midtrans, coba lagi'));

        const res = await pesanQris();

        expect(res.status).toBe(502);
        expect(res.body).toEqual({ message: 'Gagal menghubungi Midtrans, coba lagi' });

        const orders = await prisma.order.findMany();
        expect(orders).toHaveLength(1);
        expect(orders[0].paymentStatus).toBe('EXPIRED');
    });

    it('tidak menghubungi Midtrans bila pesanan tidak valid', async () => {
        const res = await pesanQris({ items: [] });

        expect(res.status).toBe(400);
        expect(createQrisCharge).not.toHaveBeenCalled();
    });
});