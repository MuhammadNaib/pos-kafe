import { z } from 'zod';

const itemSchema = z.object({
  menuId: z.number({ error: 'Menu tidak valid' }).int({ error: 'Menu tidak valid' }).positive({ error: 'Menu tidak valid' }),
  quantity: z
    .number({ error: 'Jumlah harus 1 sampai 99' })
    .int({ error: 'Jumlah harus 1 sampai 99' })
    .min(1, { error: 'Jumlah harus 1 sampai 99' })
    .max(99, { error: 'Jumlah harus 1 sampai 99' }),
});

const itemsSchema = z
  .array(itemSchema, { error: 'Pesanan masih kosong' })
  .min(1, { error: 'Pesanan masih kosong' })
  .max(50, { error: 'Maksimal 50 jenis menu dalam satu pesanan' });

export const createOrderSchema = z.discriminatedUnion(
  'paymentMethod',
  [
    z.object({
      items: itemsSchema,
      paymentMethod: z.literal('CASH'),
      cashPaid: z
        .number({ error: 'Uang yang diterima wajib diisi' })
        .int({ error: 'Uang yang diterima wajib diisi' })
        .min(0, { error: 'Uang yang diterima wajib diisi' }),
    }),
    z.object({
      items: itemsSchema,
      paymentMethod: z.literal('QRIS'),
    }),
  ],
  { error: 'Metode pembayaran tidak valid' },
);