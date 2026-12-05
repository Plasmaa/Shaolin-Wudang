import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import ShopBar from '../components/shop/ShopBar';
import { HEAD_BRANCH, MAX_QTY, MIN_QTY, formatTaka } from '../components/shop/format';
import { useCart } from '../components/shop/useCart';

const DEFAULT_DELIVERY_CONFIG = {
    inside_dhaka: 80,
    outside_dhaka: 140,
};

function mapCheckoutError(status, data) {
    if (status === 429 || data?.error === 'too_many_orders') {
        return `Too many orders were placed recently from this connection. Please wait a little while or call us at ${HEAD_BRANCH.phone}.`;
    }
    if (status === 409 || data?.error === 'unavailable') {
        return 'Some items in your cart are out of stock or no longer available. Please review the highlighted items.';
    }
    if (status === 400) {
        const fieldErrors = data?.details?.fieldErrors;
        if (fieldErrors?.phone?.length) {
            return 'Please enter a valid Bangladeshi mobile number (e.g. 01XXXXXXXXX).';
        }
        if (fieldErrors?.delivery_zone?.length) {
            return 'Please select a delivery zone (Inside Dhaka or Outside Dhaka).';
        }
        if (fieldErrors?.address?.length) {
            return fieldErrors.address[0];
        }
        if (fieldErrors?.customer_name?.length) {
            return 'Please enter your name.';
        }
        return 'Please check your name, phone number, and delivery details and try again.';
    }
    return 'Unable to place your order right now. Please try again.';
}

const ShopCheckout = () => {
    const { cart, itemCount, updateQty, removeItem, clearCart, retainProductIds } = useCart();

    const [products, setProducts] = useState([]);
    const [loadState, setLoadState] = useState('loading');
    const [deliveryConfig, setDeliveryConfig] = useState(DEFAULT_DELIVERY_CONFIG);
    const [unavailableIds, setUnavailableIds] = useState([]);

    const [customerName, setCustomerName] = useState('');
    const [phone, setPhone] = useState('');
    const [fulfillment, setFulfillment] = useState('delivery');
    const [deliveryZone, setDeliveryZone] = useState('');
    const [address, setAddress] = useState('');
    const [note, setNote] = useState('');
    const [website, setWebsite] = useState('');

    const [submitting, setSubmitting] = useState(false);
    const [formError, setFormError] = useState('');
    const [orderSuccess, setOrderSuccess] = useState(null);

    useEffect(() => {
        document.title = 'Checkout | Academy Shop';
    }, []);

    const loadCheckoutData = useCallback(async (signal) => {
        setLoadState('loading');
        try {
            const [prodRes, cfgRes] = await Promise.all([
                fetch('/api/shop/products', { signal }),
                fetch('/api/shop/config', { signal }).catch(() => null),
            ]);
            if (!prodRes.ok) {
                throw new Error('Failed to load products');
            }
            const prodJson = await prodRes.json();
            const items = Array.isArray(prodJson?.items) ? prodJson.items : [];
            setProducts(items);
            retainProductIds(new Set(items.map((p) => p.id)));

            if (cfgRes && cfgRes.ok) {
                const cfgJson = await cfgRes.json().catch(() => null);
                if (cfgJson?.delivery) {
                    setDeliveryConfig({
                        inside_dhaka: Number(cfgJson.delivery.inside_dhaka ?? 80),
                        outside_dhaka: Number(cfgJson.delivery.outside_dhaka ?? 140),
                    });
                }
            }
            setLoadState('ready');
        } catch (err) {
            if (err?.name === 'AbortError') return;
            setLoadState('error');
        }
    }, [retainProductIds]);

    useEffect(() => {
        const controller = new AbortController();
        loadCheckoutData(controller.signal);
        return () => controller.abort();
    }, [loadCheckoutData]);

    const productById = useMemo(
        () => new Map(products.map((p) => [p.id, p])),
        [products],
    );

    const unavailableSet = useMemo(
        () => new Set(unavailableIds),
        [unavailableIds],
    );

    const cartLines = useMemo(() => {
        return cart
            .map((line) => {
                const product = productById.get(line.product_id);
                if (!product) return null;
                return {
                    ...line,
                    product,
                    lineTotal: line.qty * product.sell_price,
                };
            })
            .filter(Boolean);
    }, [cart, productById]);

    const subtotal = useMemo(
        () => cartLines.reduce((sum, line) => sum + line.lineTotal, 0),
        [cartLines],
    );

    const deliveryCharge = useMemo(() => {
        if (fulfillment !== 'delivery') return 0;
        if (deliveryZone === 'inside_dhaka') return deliveryConfig.inside_dhaka;
        if (deliveryZone === 'outside_dhaka') return deliveryConfig.outside_dhaka;
        return 0;
    }, [fulfillment, deliveryZone, deliveryConfig]);

    const estimatedTotal = subtotal + deliveryCharge;

    async function handleCheckout(e) {
        e.preventDefault();
        setFormError('');

        if (cartLines.length === 0) {
            setFormError('Your cart is empty.');
            return;
        }
        if (!customerName.trim()) {
            setFormError('Please enter your name.');
            return;
        }
        if (!phone.trim()) {
            setFormError('Please enter your mobile number.');
            return;
        }
        if (fulfillment === 'delivery' && !deliveryZone) {
            setFormError('Please select a delivery zone.');
            return;
        }
        if (fulfillment === 'delivery' && !address.trim()) {
            setFormError('Please enter your delivery address.');
            return;
        }

        setSubmitting(true);
        try {
            const payload = {
                customer_name: customerName.trim(),
                phone: phone.trim(),
                fulfillment,
                delivery_zone: fulfillment === 'delivery' ? deliveryZone : undefined,
                address: fulfillment === 'delivery' ? address.trim() : undefined,
                note: note.trim() || undefined,
                items: cartLines.map((line) => ({
                    product_id: line.product_id,
                    qty: line.qty,
                })),
                website,
            };

            const res = await fetch('/api/shop/orders', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
            });

            const data = await res.json().catch(() => null);
            if (!res.ok) {
                if (res.status === 409) {
                    const badIds = Array.isArray(data?.details?.product_ids)
                        ? data.details.product_ids.map(Number)
                        : [];
                    setUnavailableIds(badIds);
                    loadCheckoutData();
                }
                setFormError(mapCheckoutError(res.status, data));
                return;
            }

            clearCart();
            setUnavailableIds([]);
            setNote('');
            setOrderSuccess({
                id: data?.order?.id ?? '',
                subtotal: data?.order?.subtotal ?? subtotal,
                delivery_charge: data?.order?.delivery_charge ?? deliveryCharge,
                total: data?.order?.total ?? estimatedTotal,
            });
        } catch {
            setFormError('Network error. Please check your connection and try again.');
        } finally {
            setSubmitting(false);
        }
    }

    return (
        <div className="min-h-screen bg-shaolin-black text-white pb-16">
            <ShopBar itemCount={itemCount} breadcrumbLabel="Checkout" />

            <div className="container mx-auto px-4 py-10 max-w-5xl">
                <h1 className="text-3xl font-bold text-shaolin-gold mb-8">Checkout</h1>

                {orderSuccess ? (
                    <div
                        role="status"
                        className="p-8 rounded-lg bg-emerald-500/10 border border-emerald-500/40 text-emerald-100 space-y-4 max-w-xl"
                    >
                        <h2 className="text-xl font-bold text-white">
                            Order #{orderSuccess.id} received. We will call you to confirm.
                        </h2>
                        <div className="space-y-1 text-sm text-emerald-200 border-t border-emerald-500/25 pt-3">
                            <div className="flex justify-between">
                                <span>Subtotal</span>
                                <span className="tabular-nums">{formatTaka(orderSuccess.subtotal)}</span>
                            </div>
                            <div className="flex justify-between">
                                <span>Delivery</span>
                                <span className="tabular-nums">{formatTaka(orderSuccess.delivery_charge)}</span>
                            </div>
                            <div className="flex justify-between text-base font-bold text-white pt-1">
                                <span>Order total</span>
                                <span className="tabular-nums">{formatTaka(orderSuccess.total)}</span>
                            </div>
                        </div>
                        <div className="pt-2">
                            <Link
                                to="/shop"
                                className="inline-block px-5 py-2.5 rounded bg-shaolin-gold text-shaolin-black font-bold text-sm hover:bg-yellow-500 transition-colors"
                            >
                                Continue Shopping
                            </Link>
                        </div>
                    </div>
                ) : loadState === 'loading' ? (
                    <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 animate-pulse" aria-busy="true">
                        <div className="lg:col-span-7 h-64 bg-shaolin-dark rounded-lg border border-white/10" />
                        <div className="lg:col-span-5 h-96 bg-shaolin-dark rounded-lg border border-white/10" />
                    </div>
                ) : loadState === 'error' ? (
                    <div className="bg-shaolin-dark border border-red-500/30 rounded-lg p-8 text-center space-y-4 max-w-lg">
                        <p className="text-gray-300">Could not load your cart details right now.</p>
                        <button
                            type="button"
                            onClick={() => loadCheckoutData()}
                            className="px-5 py-2.5 rounded bg-shaolin-gold text-shaolin-black font-bold text-sm hover:bg-yellow-500 transition-colors cursor-pointer"
                        >
                            Try Again
                        </button>
                    </div>
                ) : cartLines.length === 0 ? (
                    <div className="bg-shaolin-dark border border-shaolin-gold/15 rounded-lg p-10 text-center space-y-4 max-w-lg">
                        <h2 className="text-xl font-bold text-white">Your cart is empty</h2>
                        <p className="text-gray-400 text-sm">
                            Add uniforms, training gear, or accessories from the shop to place an order.
                        </p>
                        <Link
                            to="/shop"
                            className="inline-block px-5 py-2.5 rounded bg-shaolin-gold text-shaolin-black font-bold text-sm hover:bg-yellow-500 transition-colors"
                        >
                            Browse Shop
                        </Link>
                    </div>
                ) : (
                    <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
                        {/* Cart Items */}
                        <section className="lg:col-span-7 space-y-4" aria-label="Cart items">
                            <h2 className="text-lg font-bold text-white">
                                Cart Items ({itemCount})
                            </h2>
                            <ul className="space-y-3">
                                {cartLines.map((line) => {
                                    const isUnavailable = unavailableSet.has(line.product_id) || !line.product.in_stock;
                                    return (
                                        <li
                                            key={line.product_id}
                                            className={`p-4 rounded-lg bg-shaolin-dark border flex gap-4 ${
                                                isUnavailable
                                                    ? 'border-red-500/70'
                                                    : 'border-shaolin-gold/15'
                                            }`}
                                        >
                                            <Link
                                                to={`/shop/p/${line.product_id}`}
                                                className="w-20 h-20 rounded bg-shaolin-black border border-white/10 overflow-hidden shrink-0"
                                            >
                                                {line.product.image_url ? (
                                                    <img
                                                        src={line.product.image_url}
                                                        alt={line.product.name_en}
                                                        className="w-full h-full object-cover"
                                                    />
                                                ) : (
                                                    <div className="w-full h-full flex items-center justify-center text-shaolin-gold/35" aria-hidden="true">
                                                        <svg className="w-8 h-8" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M16 11V7a4 4 0 00-8 0v4M5 9h14l1 12H4L5 9z" />
                                                        </svg>
                                                    </div>
                                                )}
                                            </Link>

                                            <div className="flex-1 min-w-0 flex flex-col justify-between gap-2">
                                                <div className="flex items-start justify-between gap-2">
                                                    <div className="min-w-0">
                                                        <Link
                                                            to={`/shop/p/${line.product_id}`}
                                                            className="font-semibold text-white hover:text-shaolin-gold transition-colors block truncate"
                                                        >
                                                            {line.product.name_en}
                                                        </Link>
                                                        <div className="text-xs text-gray-400 mt-0.5">
                                                            {formatTaka(line.product.sell_price)} each
                                                        </div>
                                                        {isUnavailable && (
                                                            <div className="inline-block mt-1 text-xs font-medium text-red-400 bg-red-500/10 border border-red-500/30 px-2 py-0.5 rounded">
                                                                Unavailable / insufficient stock
                                                            </div>
                                                        )}
                                                    </div>
                                                    <button
                                                        type="button"
                                                        onClick={() => {
                                                            setFormError('');
                                                            setUnavailableIds((prev) => prev.filter((id) => id !== line.product_id));
                                                            removeItem(line.product_id);
                                                        }}
                                                        aria-label={`Remove ${line.product.name_en}`}
                                                        className="text-xs text-gray-400 hover:text-red-400 px-2 py-1 cursor-pointer shrink-0"
                                                    >
                                                        Remove
                                                    </button>
                                                </div>

                                                <div className="flex items-center justify-between gap-2">
                                                    <div className="inline-flex items-center gap-1.5">
                                                        <button
                                                            type="button"
                                                            onClick={() => {
                                                                setFormError('');
                                                                setUnavailableIds((prev) => prev.filter((id) => id !== line.product_id));
                                                                updateQty(line.product_id, -1);
                                                            }}
                                                            disabled={line.qty <= MIN_QTY}
                                                            aria-label={`Decrease quantity of ${line.product.name_en}`}
                                                            className="w-8 h-8 rounded bg-shaolin-black border border-white/15 text-white hover:border-shaolin-gold disabled:opacity-40 cursor-pointer"
                                                        >
                                                            -
                                                        </button>
                                                        <span className="w-8 text-center text-sm font-semibold tabular-nums">
                                                            {line.qty}
                                                        </span>
                                                        <button
                                                            type="button"
                                                            onClick={() => {
                                                                setFormError('');
                                                                setUnavailableIds((prev) => prev.filter((id) => id !== line.product_id));
                                                                updateQty(line.product_id, 1);
                                                            }}
                                                            disabled={line.qty >= MAX_QTY}
                                                            aria-label={`Increase quantity of ${line.product.name_en}`}
                                                            className="w-8 h-8 rounded bg-shaolin-black border border-white/15 text-white hover:border-shaolin-gold disabled:opacity-40 cursor-pointer"
                                                        >
                                                            +
                                                        </button>
                                                    </div>
                                                    <div className="text-sm font-bold text-shaolin-gold tabular-nums">
                                                        {formatTaka(line.lineTotal)}
                                                    </div>
                                                </div>
                                            </div>
                                        </li>
                                    );
                                })}
                            </ul>
                        </section>

                        {/* Order Form & Summary */}
                        <section className="lg:col-span-5 bg-shaolin-dark rounded-lg border border-shaolin-gold/20 p-6">
                            <form onSubmit={handleCheckout} className="space-y-4" noValidate>
                                <h2 className="text-lg font-bold text-white">Order Details</h2>

                                <div className="sr-only" aria-hidden="true">
                                    <label htmlFor="shop-website">Website</label>
                                    <input
                                        id="shop-website"
                                        name="website"
                                        type="text"
                                        tabIndex={-1}
                                        autoComplete="off"
                                        value={website}
                                        onChange={(e) => setWebsite(e.target.value)}
                                    />
                                </div>

                                <div>
                                    <label htmlFor="shop-name" className="block text-sm font-medium text-gray-200 mb-1">
                                        Full Name *
                                    </label>
                                    <input
                                        id="shop-name"
                                        type="text"
                                        required
                                        maxLength={80}
                                        value={customerName}
                                        onChange={(e) => setCustomerName(e.target.value)}
                                        placeholder="Your name"
                                        className="w-full px-3 py-2.5 rounded-lg bg-shaolin-black border border-white/15 text-white placeholder-gray-500 text-sm focus:outline-none focus:border-shaolin-gold"
                                    />
                                </div>

                                <div>
                                    <label htmlFor="shop-phone" className="block text-sm font-medium text-gray-200 mb-1">
                                        Mobile Number *
                                    </label>
                                    <input
                                        id="shop-phone"
                                        type="tel"
                                        required
                                        value={phone}
                                        onChange={(e) => setPhone(e.target.value)}
                                        placeholder="01XXXXXXXXX"
                                        aria-describedby="shop-phone-hint"
                                        className="w-full px-3 py-2.5 rounded-lg bg-shaolin-black border border-white/15 text-white placeholder-gray-500 text-sm focus:outline-none focus:border-shaolin-gold"
                                    />
                                    <p id="shop-phone-hint" className="text-xs text-gray-400 mt-1">
                                        Bangladeshi mobile number (01XXXXXXXXX)
                                    </p>
                                </div>

                                <fieldset className="space-y-2">
                                    <legend className="block text-sm font-medium text-gray-200 mb-1">
                                        Fulfillment *
                                    </legend>
                                    <div className="grid grid-cols-2 gap-2">
                                        <label
                                            className={`flex items-center gap-2 p-2.5 rounded-lg border text-sm cursor-pointer transition-colors ${
                                                fulfillment === 'delivery'
                                                    ? 'bg-shaolin-gold/15 border-shaolin-gold text-shaolin-gold font-semibold'
                                                    : 'bg-shaolin-black border-white/15 text-gray-300'
                                            }`}
                                        >
                                            <input
                                                type="radio"
                                                name="fulfillment"
                                                value="delivery"
                                                checked={fulfillment === 'delivery'}
                                                onChange={() => setFulfillment('delivery')}
                                                className="accent-shaolin-gold"
                                            />
                                            <span>Home delivery</span>
                                        </label>
                                        <label
                                            className={`flex items-center gap-2 p-2.5 rounded-lg border text-sm cursor-pointer transition-colors ${
                                                fulfillment === 'pickup'
                                                    ? 'bg-shaolin-gold/15 border-shaolin-gold text-shaolin-gold font-semibold'
                                                    : 'bg-shaolin-black border-white/15 text-gray-300'
                                            }`}
                                        >
                                            <input
                                                type="radio"
                                                name="fulfillment"
                                                value="pickup"
                                                checked={fulfillment === 'pickup'}
                                                onChange={() => setFulfillment('pickup')}
                                                className="accent-shaolin-gold"
                                            />
                                            <span>Pickup</span>
                                        </label>
                                    </div>
                                </fieldset>

                                {fulfillment === 'delivery' ? (
                                    <div className="space-y-4">
                                        <fieldset className="space-y-2">
                                            <legend className="block text-sm font-medium text-gray-200 mb-1">
                                                Delivery Zone *
                                            </legend>
                                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                                <label
                                                    className={`flex items-center gap-2 p-2.5 rounded-lg border text-sm cursor-pointer transition-colors ${
                                                        deliveryZone === 'inside_dhaka'
                                                            ? 'bg-shaolin-gold/15 border-shaolin-gold text-shaolin-gold font-semibold'
                                                            : 'bg-shaolin-black border-white/15 text-gray-300'
                                                    }`}
                                                >
                                                    <input
                                                        type="radio"
                                                        name="delivery_zone"
                                                        value="inside_dhaka"
                                                        required
                                                        checked={deliveryZone === 'inside_dhaka'}
                                                        onChange={() => setDeliveryZone('inside_dhaka')}
                                                        className="accent-shaolin-gold"
                                                    />
                                                    <span>Inside Dhaka ({formatTaka(deliveryConfig.inside_dhaka)})</span>
                                                </label>
                                                <label
                                                    className={`flex items-center gap-2 p-2.5 rounded-lg border text-sm cursor-pointer transition-colors ${
                                                        deliveryZone === 'outside_dhaka'
                                                            ? 'bg-shaolin-gold/15 border-shaolin-gold text-shaolin-gold font-semibold'
                                                            : 'bg-shaolin-black border-white/15 text-gray-300'
                                                    }`}
                                                >
                                                    <input
                                                        type="radio"
                                                        name="delivery_zone"
                                                        value="outside_dhaka"
                                                        required
                                                        checked={deliveryZone === 'outside_dhaka'}
                                                        onChange={() => setDeliveryZone('outside_dhaka')}
                                                        className="accent-shaolin-gold"
                                                    />
                                                    <span>Outside Dhaka ({formatTaka(deliveryConfig.outside_dhaka)})</span>
                                                </label>
                                            </div>
                                        </fieldset>

                                        <div>
                                            <label htmlFor="shop-address" className="block text-sm font-medium text-gray-200 mb-1">
                                                Delivery Address *
                                            </label>
                                            <textarea
                                                id="shop-address"
                                                rows={3}
                                                required
                                                maxLength={300}
                                                value={address}
                                                onChange={(e) => setAddress(e.target.value)}
                                                placeholder="House, road, area, city..."
                                                className="w-full px-3 py-2 rounded-lg bg-shaolin-black border border-white/15 text-white placeholder-gray-500 text-sm focus:outline-none focus:border-shaolin-gold"
                                            />
                                        </div>
                                    </div>
                                ) : (
                                    <div className="p-3 rounded-lg bg-shaolin-black border border-shaolin-gold/25 text-xs text-gray-200 leading-relaxed">
                                        Pickup from our {HEAD_BRANCH.name} — {HEAD_BRANCH.address} · {HEAD_BRANCH.phone}
                                    </div>
                                )}

                                <div>
                                    <label htmlFor="shop-note" className="block text-sm font-medium text-gray-200 mb-1">
                                        Note (optional)
                                    </label>
                                    <textarea
                                        id="shop-note"
                                        rows={2}
                                        maxLength={300}
                                        value={note}
                                        onChange={(e) => setNote(e.target.value)}
                                        placeholder="Size preference or delivery instructions..."
                                        className="w-full px-3 py-2 rounded-lg bg-shaolin-black border border-white/15 text-white placeholder-gray-500 text-sm focus:outline-none focus:border-shaolin-gold"
                                    />
                                </div>

                                {/* Summary */}
                                <div className="pt-3 border-t border-white/10 space-y-2 text-sm">
                                    <div className="flex items-center justify-between text-gray-300">
                                        <span>Subtotal</span>
                                        <span className="tabular-nums">{formatTaka(subtotal)}</span>
                                    </div>
                                    <div className="flex items-center justify-between text-gray-300">
                                        <span>Delivery</span>
                                        <span className="tabular-nums">
                                            {fulfillment === 'pickup'
                                                ? formatTaka(0)
                                                : deliveryZone
                                                    ? formatTaka(deliveryCharge)
                                                    : 'Select zone'}
                                        </span>
                                    </div>
                                    <div className="flex items-center justify-between pt-2 border-t border-white/10">
                                        <span className="font-semibold text-white">Total</span>
                                        <span className="text-xl font-bold text-shaolin-gold tabular-nums">
                                            {formatTaka(estimatedTotal)}
                                        </span>
                                    </div>
                                </div>

                                {formError && (
                                    <div
                                        role="alert"
                                        className="p-3 rounded-lg bg-red-500/10 border border-red-500/40 text-xs text-red-300"
                                    >
                                        {formError}
                                    </div>
                                )}

                                <button
                                    type="submit"
                                    disabled={submitting}
                                    className="w-full py-3 px-4 rounded bg-shaolin-gold text-shaolin-black font-bold uppercase tracking-wide text-sm hover:bg-yellow-500 transition-colors disabled:opacity-50 cursor-pointer"
                                >
                                    {submitting ? 'Placing Order...' : 'Place Order'}
                                </button>
                            </form>
                        </section>
                    </div>
                )}
            </div>
        </div>
    );
};

export default ShopCheckout;
