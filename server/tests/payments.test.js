import { beforeEach, describe, expect, it, vi } from 'vitest';
import prisma from '../src/lib/prisma.js';
import HttpError from '../src/utils/HttpError.js';
import { cancelTransaction, createQrisCharge, getTransactionStatus } from '../src/lib/midtrans.js';
import { loginAs } from './helpers/agent.js';
import { createHash } from 'node:crypto';
import request from 'supertest';
import app from '../src/app.js';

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

async function buatPesananQris(agent = kasir) {
    const res = await agent.post('/api/orders').send({
        items: [{ menuId: americano.id, quantity: 1 }],
        paymentMethod: 'QRIS',
    });
    return prisma.order.findUnique({ where: { id: res.body.id } });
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

describe('POST /api/payments/midtrans (webhook)', () => {
    function tandaTangani(body) {
        const signature_key = createHash('sha512')
            .update(body.order_id + body.status_code + body.gross_amount + process.env.MIDTRANS_SIGNATURE_KEY)
            .digest('hex');
        return { ...body, signature_key };
    }

    async function buatPesananQris() {
        const res = await pesanQris();
        return prisma.order.findUnique({ where: { id: res.body.id } });
    }

    function notifikasi(order, transaction_status, ubah = {}) {
        return tandaTangani({
            order_id: order.paymentRef,
            status_code: '200',
            gross_amount: `${order.total}.00`,
            transaction_status,
            ...ubah,
        });
    }

    function kirim(body) {
        return request(app).post('/api/payments/midtrans').send(body);
    }

    async function statusPesanan(order) {
        const terbaru = await prisma.order.findUnique({ where: { id: order.id } });
        return terbaru.paymentStatus;
    }

    it('settlement yang sah menjadikan pesanan PAID, tanpa perlu login', async () => {
        const order = await buatPesananQris();

        const res = await kirim(notifikasi(order, 'settlement'));

        expect(res.status).toBe(200);
        expect(await statusPesanan(order)).toBe('PAID');
    });

    it('menolak signature palsu', async () => {
        const order = await buatPesananQris();

        const res = await kirim({ ...notifikasi(order, 'settlement'), signature_key: 'palsu' });

        expect(res.status).toBe(403);
        expect(res.body).toEqual({ message: 'Signature tidak valid' });
        expect(await statusPesanan(order)).toBe('UNPAID');
    });

    it('notifikasi dobel atau terlambat tidak membuat status mundur', async () => {
        const order = await buatPesananQris();

        expect((await kirim(notifikasi(order, 'settlement'))).status).toBe(200);
        expect((await kirim(notifikasi(order, 'settlement'))).status).toBe(200);
        expect((await kirim(notifikasi(order, 'pending'))).status).toBe(200);

        expect(await statusPesanan(order)).toBe('PAID');
    });

    it('expire menjadikan pesanan EXPIRED', async () => {
        const order = await buatPesananQris();

        await kirim(notifikasi(order, 'expire'));

        expect(await statusPesanan(order)).toBe('EXPIRED');
    });

    it('mengabaikan nominal yang tidak sama dengan total pesanan', async () => {
        const order = await buatPesananQris();

        const res = await kirim(notifikasi(order, 'settlement', { gross_amount: '1.00' }));

        expect(res.status).toBe(200);
        expect(await statusPesanan(order)).toBe('UNPAID');
    });

    it('menjawab 200 untuk pesanan yang tidak dikenal', async () => {
        const res = await kirim(
            tandaTangani({ order_id: 'KS-999999-xyz', status_code: '200', gross_amount: '10000.00', transaction_status: 'settlement' }),
        );

        expect(res.status).toBe(200);
    });
});

describe('GET /api/orders/:id/payment (polling)', () => {
    it('menanyakan Midtrans dan menjadikan PAID bila sudah settlement', async () => {
        const order = await buatPesananQris();
        vi.mocked(getTransactionStatus).mockResolvedValue('settlement');

        const res = await kasir.get(`/api/orders/${order.id}/payment`);

        expect(res.status).toBe(200);
        expect(res.body.paymentStatus).toBe('PAID');
        expect(getTransactionStatus).toHaveBeenCalledWith(order.paymentRef);
    });

    it('tetap UNPAID bila Midtrans masih pending', async () => {
        const order = await buatPesananQris();
        vi.mocked(getTransactionStatus).mockResolvedValue('pending');

        const res = await kasir.get(`/api/orders/${order.id}/payment`);

        expect(res.body.paymentStatus).toBe('UNPAID');
    });

    it('tidak menanyakan Midtrans untuk pesanan tunai', async () => {
        const tunai = await kasir
            .post('/api/orders')
            .send({ items: [{ menuId: americano.id, quantity: 1 }], paymentMethod: 'CASH', cashPaid: 50000 });

        const res = await kasir.get(`/api/orders/${tunai.body.id}/payment`);

        expect(res.body.paymentStatus).toBe('PAID');
        expect(getTransactionStatus).not.toHaveBeenCalled();
    });

    it('tidak menanyakan Midtrans untuk pesanan yang sudah lunas', async () => {
        const order = await buatPesananQris();
        await prisma.order.update({ where: { id: order.id }, data: { paymentStatus: 'PAID' } });

        await kasir.get(`/api/orders/${order.id}/payment`);

        expect(getTransactionStatus).not.toHaveBeenCalled();
    });

    it('bila Midtrans error: tetap 200 dengan status dari database', async () => {
        const order = await buatPesananQris();
        vi.mocked(getTransactionStatus).mockRejectedValue(new HttpError(502, 'Gagal menghubungi Midtrans, coba lagi'));

        const res = await kasir.get(`/api/orders/${order.id}/payment`);

        expect(res.status).toBe(200);
        expect(res.body.paymentStatus).toBe('UNPAID');
    });

    it('kasir tidak bisa mengecek pesanan kasir lain', async () => {
        const admin = await loginAs('ADMIN');
        const milikAdmin = await buatPesananQris(admin);

        const res = await kasir.get(`/api/orders/${milikAdmin.id}/payment`);

        expect(res.status).toBe(404);
        expect(res.body).toEqual({ message: 'Pesanan tidak ditemukan' });
    });
});

describe('POST /api/orders/:id/cancel', () => {
    it('membatalkan QRIS yang belum dibayar', async () => {
        const order = await buatPesananQris();

        const res = await kasir.post(`/api/orders/${order.id}/cancel`);

        expect(res.status).toBe(200);
        expect(res.body.paymentStatus).toBe('EXPIRED');
        expect(cancelTransaction).toHaveBeenCalledWith(order.paymentRef);
    });

    it('menolak membatalkan pesanan tunai', async () => {
        const tunai = await kasir
            .post('/api/orders')
            .send({ items: [{ menuId: americano.id, quantity: 1 }], paymentMethod: 'CASH', cashPaid: 50000 });

        const res = await kasir.post(`/api/orders/${tunai.body.id}/cancel`);

        expect(res.status).toBe(409);
        expect(res.body).toEqual({ message: 'Pesanan tidak bisa dibatalkan' });
        expect(cancelTransaction).not.toHaveBeenCalled();
    });

    it('menolak membatalkan pesanan yang sudah lunas', async () => {
        const order = await buatPesananQris();
        await prisma.order.update({ where: { id: order.id }, data: { paymentStatus: 'PAID' } });

        const res = await kasir.post(`/api/orders/${order.id}/cancel`);

        expect(res.status).toBe(409);
        expect(res.body).toEqual({ message: 'Pesanan tidak bisa dibatalkan' });
    });

    it('kasir tidak bisa membatalkan pesanan kasir lain', async () => {
        const admin = await loginAs('ADMIN');
        const milikAdmin = await buatPesananQris(admin);

        const res = await kasir.post(`/api/orders/${milikAdmin.id}/cancel`);

        expect(res.status).toBe(404);
        expect(res.body).toEqual({ message: 'Pesanan tidak ditemukan' });
    });
});