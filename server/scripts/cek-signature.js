import 'dotenv/config';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const notifikasi = JSON.parse(readFileSync(new URL('./notifikasi.json', import.meta.url), 'utf8'));
const key = process.env.MIDTRANS_SERVER_KEY ?? '';

function tandaTangan({ order_id, status_code, gross_amount }) {
    return createHash('sha512').update(`${order_id}${status_code}${gross_amount}${key}`).digest('hex');
}

const response = await fetch(`${process.env.MIDTRANS_API_URL}/v2/${notifikasi.order_id}/status`, {
    headers: {
        Accept: 'application/json',
        Authorization: `Basic ${Buffer.from(`${key}:`).toString('base64')}`,
    },
});
const status = await response.json();

console.log('merchant_id notifikasi :', notifikasi.merchant_id);
console.log('merchant_id status API :', status.merchant_id);
console.log('status API             :', status.status_code, status.transaction_status);
console.log('cocok dgn status API   :', tandaTangan(status) === status.signature_key);
console.log('cocok dgn notifikasi   :', tandaTangan(notifikasi) === notifikasi.signature_key);
console.log('signature keduanya sama:', status.signature_key === notifikasi.signature_key);