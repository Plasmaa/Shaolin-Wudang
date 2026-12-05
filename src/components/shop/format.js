export const CART_STORAGE_KEY = 'shop.cart.v1';
export const MIN_QTY = 1;
export const MAX_QTY = 20;

export const HEAD_BRANCH = {
    name: 'Dhaka (Head Branch)',
    address: 'Kalabagan, Dhaka',
    phone: '01777-449977',
};

export function clampQty(qty) {
    const n = Math.round(Number(qty) || 1);
    return Math.min(MAX_QTY, Math.max(MIN_QTY, n));
}

export function formatTaka(amount) {
    const n = Math.round(Number(amount) || 0);
    return `৳${n.toLocaleString('en-BD')}`;
}
