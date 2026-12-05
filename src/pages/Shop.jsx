import React, { useCallback, useEffect, useMemo, useState } from 'react';

const CART_STORAGE_KEY = 'shop.cart.v1';
const MIN_QTY = 1;
const MAX_QTY = 20;
const PICKUP_BRANCH_INFO = 'Pickup from our Dhaka head branch, Kalabagan (Kalabagan, Dhaka · 01777-449977)';

function clampQty(qty) {
    const n = Math.round(Number(qty) || 1);
    return Math.min(MAX_QTY, Math.max(MIN_QTY, n));
}

function readStoredCart() {
    try {
        const raw = window.localStorage.getItem(CART_STORAGE_KEY);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        const seen = new Set();
        const cleaned = [];
        for (const item of parsed) {
            const pid = Number(item?.product_id);
            if (!Number.isInteger(pid) || pid <= 0 || seen.has(pid)) continue;
            seen.add(pid);
            cleaned.push({ product_id: pid, qty: clampQty(item?.qty) });
        }
        return cleaned;
    } catch {
        return [];
    }
}

function writeStoredCart(items) {
    try {
        window.localStorage.setItem(CART_STORAGE_KEY, JSON.stringify(items));
    } catch {
        // Ignore storage quota / private browsing errors
    }
}

function formatTaka(amount) {
    const n = Math.round(Number(amount) || 0);
    return `৳${n.toLocaleString('en-BD')}`;
}

function mapCheckoutError(status, data) {
    if (status === 429 || data?.error === 'too_many_orders') {
        return 'Too many orders were placed recently from this connection. Please wait a little while or call us at 01777-449977.';
    }
    if (status === 409 || data?.error === 'unavailable') {
        return 'Some items in your cart are out of stock or no longer available. Please review the highlighted items.';
    }
    if (status === 400) {
        const fieldErrors = data?.details?.fieldErrors;
        if (fieldErrors?.phone?.length) {
            return 'Please enter a valid Bangladeshi mobile number (e.g. 01XXXXXXXXX).';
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

const Shop = () => {
    const [products, setProducts] = useState([]);
    const [loadState, setLoadState] = useState('loading'); // 'loading' | 'ready' | 'error'
    const [cart, setCart] = useState(readStoredCart);
    const [unavailableIds, setUnavailableIds] = useState([]);
    const [mobileCartOpen, setMobileCartOpen] = useState(false);

    const [customerName, setCustomerName] = useState('');
    const [phone, setPhone] = useState('');
    const [fulfillment, setFulfillment] = useState('delivery');
    const [address, setAddress] = useState('');
    const [note, setNote] = useState('');
    const [website, setWebsite] = useState('');

    const [submitting, setSubmitting] = useState(false);
    const [formError, setFormError] = useState('');
    const [orderSuccess, setOrderSuccess] = useState(null);

    const loadProducts = useCallback(async (signal) => {
        setLoadState('loading');
        try {
            const res = await fetch('/api/shop/products', { signal });
            if (!res.ok) {
                throw new Error('Failed to load products');
            }
            const data = await res.json();
            const items = Array.isArray(data?.items) ? data.items : [];
            setProducts(items);
            const listedIds = new Set(items.map((p) => p.id));
            setCart((prev) => prev.filter((line) => listedIds.has(line.product_id)));
            setLoadState('ready');
        } catch (err) {
            if (err?.name === 'AbortError') return;
            setLoadState('error');
        }
    }, []);

    useEffect(() => {
        const controller = new AbortController();
        loadProducts(controller.signal);
        return () => controller.abort();
    }, [loadProducts]);

    useEffect(() => {
        writeStoredCart(cart);
    }, [cart]);

    useEffect(() => {
        if (!mobileCartOpen) return undefined;
        const onKeyDown = (e) => {
            if (e.key === 'Escape') setMobileCartOpen(false);
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [mobileCartOpen]);

    const productById = useMemo(
        () => new Map(products.map((p) => [p.id, p])),
        [products],
    );

    const cartMap = useMemo(
        () => new Map(cart.map((c) => [c.product_id, c.qty])),
        [cart],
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

    const itemCount = useMemo(
        () => cartLines.reduce((sum, line) => sum + line.qty, 0),
        [cartLines],
    );

    const subtotal = useMemo(
        () => cartLines.reduce((sum, line) => sum + line.lineTotal, 0),
        [cartLines],
    );

    function addToCart(productId) {
        setOrderSuccess(null);
        setFormError('');
        setUnavailableIds((prev) => prev.filter((id) => id !== productId));
        setCart((prev) => {
            const existing = prev.find((line) => line.product_id === productId);
            if (existing) {
                return prev.map((line) =>
                    line.product_id === productId
                        ? { ...line, qty: clampQty(line.qty + 1) }
                        : line,
                );
            }
            return [...prev, { product_id: productId, qty: 1 }];
        });
    }

    function updateQty(productId, delta) {
        setFormError('');
        setUnavailableIds((prev) => prev.filter((id) => id !== productId));
        setCart((prev) =>
            prev.map((line) =>
                line.product_id === productId
                    ? { ...line, qty: clampQty(line.qty + delta) }
                    : line,
            ),
        );
    }

    function removeFromCart(productId) {
        setFormError('');
        setUnavailableIds((prev) => prev.filter((id) => id !== productId));
        setCart((prev) => prev.filter((line) => line.product_id !== productId));
    }

    async function handleCheckout(e) {
        e.preventDefault();
        setFormError('');
        setOrderSuccess(null);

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
                    loadProducts();
                }
                setFormError(mapCheckoutError(res.status, data));
                return;
            }

            setCart([]);
            writeStoredCart([]);
            setUnavailableIds([]);
            setNote('');
            setMobileCartOpen(false);
            setOrderSuccess({
                id: data?.order?.id ?? '',
                total: data?.order?.total ?? subtotal,
            });
        } catch {
            setFormError('Network error. Please check your connection and try again.');
        } finally {
            setSubmitting(false);
        }
    }

    const cartAndCheckoutContent = (
        <div className="space-y-6">
            <div className="flex items-center justify-between border-b border-shaolin-gold/20 pb-3">
                <h2 className="text-xl font-bold text-shaolin-gold">
                    Your Cart {itemCount > 0 ? `(${itemCount})` : ''}
                </h2>
                {mobileCartOpen && (
                    <button
                        type="button"
                        onClick={() => setMobileCartOpen(false)}
                        aria-label="Close cart"
                        className="lg:hidden min-h-10 min-w-10 inline-flex items-center justify-center rounded border border-white/15 text-gray-300 hover:text-white cursor-pointer"
                    >
                        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                        </svg>
                    </button>
                )}
            </div>

            {cartLines.length === 0 ? (
                <div className="py-8 text-center text-gray-400 text-sm border border-dashed border-white/15 rounded-lg">
                    Your cart is empty. Add gear or uniforms from the shop to place an order.
                </div>
            ) : (
                <>
                    <ul className="space-y-3" aria-label="Cart items">
                        {cartLines.map((line) => {
                            const isUnavailable = unavailableSet.has(line.product_id) || !line.product.in_stock;
                            return (
                                <li
                                    key={line.product_id}
                                    className={`p-3 rounded-lg bg-shaolin-black border ${
                                        isUnavailable
                                            ? 'border-red-500/70'
                                            : 'border-shaolin-gold/15'
                                    }`}
                                >
                                    <div className="flex items-start justify-between gap-2">
                                        <div className="min-w-0">
                                            <div className="font-semibold text-white text-sm truncate">
                                                {line.product.name_en}
                                            </div>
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
                                            onClick={() => removeFromCart(line.product_id)}
                                            aria-label={`Remove ${line.product.name_en}`}
                                            className="text-xs text-gray-400 hover:text-red-400 px-2 py-1 cursor-pointer shrink-0"
                                        >
                                            Remove
                                        </button>
                                    </div>

                                    <div className="mt-3 flex items-center justify-between gap-2">
                                        <div className="inline-flex items-center gap-1.5">
                                            <button
                                                type="button"
                                                onClick={() => updateQty(line.product_id, -1)}
                                                disabled={line.qty <= MIN_QTY}
                                                aria-label={`Decrease quantity of ${line.product.name_en}`}
                                                className="w-8 h-8 rounded bg-shaolin-dark border border-white/15 text-white hover:border-shaolin-gold disabled:opacity-40 cursor-pointer"
                                            >
                                                -
                                            </button>
                                            <span className="w-8 text-center text-sm font-semibold tabular-nums">
                                                {line.qty}
                                            </span>
                                            <button
                                                type="button"
                                                onClick={() => updateQty(line.product_id, 1)}
                                                disabled={line.qty >= MAX_QTY}
                                                aria-label={`Increase quantity of ${line.product.name_en}`}
                                                className="w-8 h-8 rounded bg-shaolin-dark border border-white/15 text-white hover:border-shaolin-gold disabled:opacity-40 cursor-pointer"
                                            >
                                                +
                                            </button>
                                        </div>
                                        <div className="text-sm font-bold text-shaolin-gold tabular-nums">
                                            {formatTaka(line.lineTotal)}
                                        </div>
                                    </div>
                                </li>
                            );
                        })}
                    </ul>

                    <div className="flex items-center justify-between pt-3 border-t border-white/10">
                        <span className="text-sm font-medium text-gray-300">Subtotal</span>
                        <span className="text-xl font-bold text-shaolin-gold tabular-nums">
                            {formatTaka(subtotal)}
                        </span>
                    </div>

                    <form onSubmit={handleCheckout} className="space-y-4 pt-3 border-t border-shaolin-gold/20" noValidate>
                        <h3 className="text-lg font-bold text-white">Order Details</h3>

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
                                <p className="text-xs text-shaolin-gold/90 mt-1">
                                    Delivery charge will be confirmed by phone.
                                </p>
                            </div>
                        ) : (
                            <div className="p-3 rounded-lg bg-shaolin-black border border-shaolin-gold/25 text-xs text-gray-200 leading-relaxed">
                                {PICKUP_BRANCH_INFO}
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
                </>
            )}
        </div>
    );

    return (
        <div className="min-h-screen bg-shaolin-black text-white pb-24 lg:pb-12">
            {/* Hero Banner */}
            <section className="bg-shaolin-dark py-14 border-b border-shaolin-gold/20">
                <div className="container mx-auto px-4 text-center">
                    <h1 className="text-4xl md:text-5xl font-bold text-shaolin-gold mb-3">
                        Academy Shop
                    </h1>
                    <div className="w-24 h-1 bg-shaolin-gold mx-auto mb-4"></div>
                    <p className="text-gray-400 max-w-2xl mx-auto">
                        Official uniforms, training gear, and accessories from Shaolin &amp; Wudang Kung-Fu School Bangladesh.
                    </p>
                </div>
            </section>

            <div className="container mx-auto px-4 py-10">
                {orderSuccess && (
                    <div
                        role="status"
                        className="mb-8 p-5 rounded-lg bg-emerald-500/10 border border-emerald-500/40 text-emerald-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
                    >
                        <div>
                            <div className="text-base font-bold text-white">
                                Order #{orderSuccess.id} received. We will call you to confirm.
                            </div>
                            <div className="text-sm text-emerald-300 mt-1">
                                Order total: <span className="font-bold tabular-nums">{formatTaka(orderSuccess.total)}</span>
                            </div>
                        </div>
                        <button
                            type="button"
                            onClick={() => setOrderSuccess(null)}
                            className="self-start sm:self-center text-xs px-3 py-1.5 rounded border border-emerald-400/40 text-emerald-200 hover:bg-emerald-500/20 cursor-pointer"
                        >
                            Dismiss
                        </button>
                    </div>
                )}

                <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
                    {/* Product Grid */}
                    <div className="lg:col-span-8">
                        {loadState === 'loading' ? (
                            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-6" aria-busy="true" aria-label="Loading products">
                                {[1, 2, 3, 4, 5, 6].map((n) => (
                                    <div
                                        key={n}
                                        className="bg-shaolin-dark rounded-lg border border-shaolin-gold/10 overflow-hidden animate-pulse"
                                    >
                                        <div className="aspect-[4/3] bg-shaolin-black" />
                                        <div className="p-5 space-y-3">
                                            <div className="h-5 bg-white/10 rounded w-3/4" />
                                            <div className="h-4 bg-white/5 rounded w-full" />
                                            <div className="h-9 bg-white/10 rounded w-full mt-4" />
                                        </div>
                                    </div>
                                ))}
                            </div>
                        ) : loadState === 'error' ? (
                            <div className="bg-shaolin-dark border border-red-500/30 rounded-lg p-8 text-center space-y-4">
                                <p className="text-gray-300">
                                    Could not load shop products right now.
                                </p>
                                <button
                                    type="button"
                                    onClick={() => loadProducts()}
                                    className="px-5 py-2.5 rounded bg-shaolin-gold text-shaolin-black font-bold text-sm hover:bg-yellow-500 transition-colors cursor-pointer"
                                >
                                    Try Again
                                </button>
                            </div>
                        ) : products.length === 0 ? (
                            <div className="bg-shaolin-dark border border-shaolin-gold/15 rounded-lg p-12 text-center space-y-2">
                                <h2 className="text-xl font-bold text-white">No products available yet</h2>
                                <p className="text-gray-400 text-sm">
                                    Please check back soon or contact our Dhaka head branch at 01777-449977.
                                </p>
                            </div>
                        ) : (
                            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-6">
                                {products.map((product) => {
                                    const qtyInCart = cartMap.get(product.id) || 0;
                                    const outOfStock = !product.in_stock;

                                    return (
                                        <article
                                            key={product.id}
                                            className="flex flex-col bg-shaolin-dark rounded-lg overflow-hidden border border-shaolin-gold/15 hover:border-shaolin-gold/50 transition-colors duration-300"
                                        >
                                            <div className="aspect-[4/3] w-full bg-shaolin-black overflow-hidden relative">
                                                {product.image_url ? (
                                                    <img
                                                        src={product.image_url}
                                                        alt={product.name_en}
                                                        loading="lazy"
                                                        decoding="async"
                                                        className="w-full h-full object-cover"
                                                    />
                                                ) : (
                                                    <div className="w-full h-full flex items-center justify-center text-shaolin-gold/35" aria-hidden="true">
                                                        <svg className="w-14 h-14" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M16 11V7a4 4 0 00-8 0v4M5 9h14l1 12H4L5 9z" />
                                                        </svg>
                                                    </div>
                                                )}
                                                {outOfStock && (
                                                    <span className="absolute top-3 right-3 bg-shaolin-black/90 text-red-400 border border-red-500/40 text-xs font-semibold px-2.5 py-1 rounded-full">
                                                        Out of stock
                                                    </span>
                                                )}
                                            </div>

                                            <div className="p-5 flex-1 flex flex-col justify-between gap-4">
                                                <div className="space-y-1.5">
                                                    <h2 className="text-lg font-bold text-white leading-snug">
                                                        {product.name_en}
                                                    </h2>
                                                    {product.name_bn && (
                                                        <p className="text-sm text-gray-400">
                                                            {product.name_bn}
                                                        </p>
                                                    )}
                                                    {product.description && (
                                                        <p className="text-sm text-gray-400 leading-relaxed pt-1">
                                                            {product.description}
                                                        </p>
                                                    )}
                                                </div>

                                                <div className="pt-3 border-t border-white/10 flex items-center justify-between gap-3">
                                                    <span className="text-xl font-bold text-shaolin-gold tabular-nums">
                                                        {formatTaka(product.sell_price)}
                                                    </span>
                                                    <button
                                                        type="button"
                                                        disabled={outOfStock || qtyInCart >= MAX_QTY}
                                                        onClick={() => addToCart(product.id)}
                                                        className="px-4 py-2 rounded bg-shaolin-gold text-shaolin-black font-bold text-xs uppercase tracking-wider hover:bg-yellow-500 transition-colors disabled:bg-white/10 disabled:text-gray-400 disabled:cursor-not-allowed cursor-pointer"
                                                    >
                                                        {outOfStock
                                                            ? 'Out of stock'
                                                            : qtyInCart > 0
                                                                ? `Add (${qtyInCart} in cart)`
                                                                : 'Add to Cart'}
                                                    </button>
                                                </div>
                                            </div>
                                        </article>
                                    );
                                })}
                            </div>
                        )}
                    </div>

                    {/* Desktop Cart & Checkout Panel */}
                    <aside className="hidden lg:block lg:col-span-4 lg:sticky lg:top-24 bg-shaolin-dark rounded-lg border border-shaolin-gold/20 p-6">
                        {cartAndCheckoutContent}
                    </aside>
                </div>
            </div>

            {/* Mobile Sticky Cart Button */}
            <div className="lg:hidden fixed bottom-0 inset-x-0 z-40 bg-shaolin-dark border-t border-shaolin-gold/25 p-3">
                <button
                    type="button"
                    onClick={() => setMobileCartOpen(true)}
                    className="w-full py-3 px-4 rounded-lg bg-shaolin-gold text-shaolin-black font-bold text-sm flex items-center justify-between cursor-pointer"
                >
                    <span className="inline-flex items-center gap-2">
                        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 11V7a4 4 0 00-8 0v4M5 9h14l1 12H4L5 9z" />
                        </svg>
                        <span>View Cart ({itemCount})</span>
                    </span>
                    <span className="tabular-nums">{formatTaka(subtotal)}</span>
                </button>
            </div>

            {/* Mobile Cart & Checkout Drawer */}
            {mobileCartOpen && (
                <div
                    className="lg:hidden fixed inset-0 z-50 flex justify-end bg-black/80"
                    role="dialog"
                    aria-modal="true"
                    aria-label="Shopping Cart"
                    onClick={(e) => {
                        if (e.target === e.currentTarget) setMobileCartOpen(false);
                    }}
                >
                    <div className="w-full max-w-md bg-shaolin-dark h-full overflow-y-auto p-5 border-l border-shaolin-gold/25">
                        {cartAndCheckoutContent}
                    </div>
                </div>
            )}
        </div>
    );
};

export default Shop;
