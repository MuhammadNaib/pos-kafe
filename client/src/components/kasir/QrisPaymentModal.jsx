import { useEffect, useState } from 'react';
import { LoaderCircle, TimerOff } from 'lucide-react';
import toast from 'react-hot-toast';
import { api } from '../../lib/api.js';
import { formatRupiah } from '../../lib/format.js';
import Modal from '../ui/Modal.jsx';

const JEDA_CEK_MS = 3000;

function formatSisa(detik) {
  const menit = String(Math.floor(detik / 60)).padStart(2, '0');
  const sisaDetik = String(detik % 60).padStart(2, '0');
  return `${menit}:${sisaDetik}`;
}

export default function QrisPaymentModal({ order, onPaid, onClose }) {
  const [sekarang, setSekarang] = useState(() => Date.now());
  const [kedaluwarsa, setKedaluwarsa] = useState(false);
  const [membatalkan, setMembatalkan] = useState(false);

  const sisaDetik = Math.max(0, Math.ceil((new Date(order.expiresAt).getTime() - sekarang) / 1000));
  const habis = kedaluwarsa || sisaDetik === 0;

  useEffect(() => {
    const timer = setInterval(() => setSekarang(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    let aktif = true;
    let timer;

    async function cekStatus() {
      try {
        const terbaru = await api(`/orders/${order.id}/payment`);
        if (!aktif) return;

        if (terbaru.paymentStatus === 'PAID') {
          onPaid(terbaru);
          return;
        }

        if (terbaru.paymentStatus === 'EXPIRED') {
          setKedaluwarsa(true);
          return;
        }
      } catch {
        // Gangguan sesaat: coba lagi di putaran berikutnya.
      }

      if (aktif) timer = setTimeout(cekStatus, JEDA_CEK_MS);
    }

    timer = setTimeout(cekStatus, JEDA_CEK_MS);

    return () => {
      aktif = false;
      clearTimeout(timer);
    };
  }, [order.id]);

  async function batalkan() {
    if (membatalkan) return;
    setMembatalkan(true);

    try {
      await api(`/orders/${order.id}/cancel`, { method: 'POST' });
      toast('Pembayaran QRIS dibatalkan');
      onClose();
    } catch (error) {
      toast.error(error.message);
      setMembatalkan(false);
    }
  }

  return (
    <Modal open title="Bayar QRIS" onClose={habis ? onClose : batalkan} dismissible={false}>
      <div className="text-center">
        <p className="text-sm text-kopi-600">Total tagihan</p>
        <p className="mt-1 text-3xl font-extrabold tabular-nums">{formatRupiah(order.total)}</p>

        <div className="relative mx-auto mt-5 grid size-60 place-items-center rounded-2xl bg-white p-3 ring-1 ring-garis">
          <img
            src={order.qrUrl}
            alt={`Kode QRIS untuk pesanan ${order.code}`}
            className={`size-full object-contain ${habis ? 'opacity-15' : ''}`}
          />
          {habis && (
            <div className="absolute inset-0 grid place-items-center">
              <div className="flex flex-col items-center gap-2 text-red-700">
                <TimerOff className="size-8" />
                <p className="font-bold">QR kedaluwarsa</p>
              </div>
            </div>
          )}
        </div>

        {habis ? (
          <p className="mt-4 text-sm text-kopi-600">Pesanan tidak dibayar. Keranjang masih utuh, silakan pilih metode lain.</p>
        ) : (
          <>
            <p className="mt-4 text-sm text-kopi-600">Minta pelanggan memindai dengan aplikasi e-wallet atau m-banking.</p>
            <div className="mt-3 flex items-center justify-center gap-3 text-sm">
              <span className="flex items-center gap-1.5 text-kopi-600">
                <LoaderCircle className="size-4 animate-spin text-jeruk-500" />
                Menunggu pembayaran
              </span>
              <span
                className={`rounded-full px-3 py-1 font-bold tabular-nums ${
                  sisaDetik <= 60 ? 'bg-pastel-merah text-red-700' : 'bg-pastel-kuning text-kopi-900'
                }`}
                aria-label={`Sisa waktu ${formatSisa(sisaDetik)}`}
              >
                {formatSisa(sisaDetik)}
              </span>
            </div>
          </>
        )}
      </div>

      <div className="mt-6 flex justify-end">
        {habis ? (
          <button
            type="button"
            onClick={onClose}
            data-autofocus
            className="rounded-xl bg-jeruk-500 px-5 py-2.5 text-sm font-bold text-white hover:bg-jeruk-600"
          >
            Tutup
          </button>
        ) : (
          <button
            type="button"
            onClick={batalkan}
            disabled={membatalkan}
            className="rounded-xl px-4 py-2.5 text-sm font-semibold text-red-600 ring-1 ring-red-200 hover:bg-pastel-merah disabled:opacity-50"
          >
            {membatalkan ? 'Membatalkan…' : 'Batalkan'}
          </button>
        )}
      </div>
    </Modal>
  );
}