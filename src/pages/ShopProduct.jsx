import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import ShopBar from '../components/shop/ShopBar';
import { MAX_QTY, MIN_QTY, clampQty, formatTaka } from '../components/shop/format';
import { useCart } from '../components/shop/useCart';

const ShopProduct = () => {
    const { id } = useParams();
    const navigate = useNavigate();
    const { cartMap, itemCount, addItem } = useCart();

    const [product, setProduct] = useState(null);
    const [loadState, setLoadState] = useState('loading'); // 'loading' | 'ready' | 'not_found' | 'error'
    const [activeIndex, setActiveIndex] = useState(0);
    const [qty, setQty] = useState(1);
    const [addedNotice, setAddedNotice] = useState(false);
    const touchStartX = useRef(null);

    const loadProduct = useCallback(async (signal) => {
        setLoadState('loading');
        setActiveIndex(0);
        setQty(1);
        setAddedNotice(false);
        try {
            const res = await fetch(`/api/shop/products/${encodeURIComponent(id || '')}`, { signal });
            if (res.status === 404) {
                setProduct(null);
                setLoadState('not_found');
                return;
            }
            if (!res.ok) {
                throw new Error('Failed to load product');
            }
            const data = await res.json();
            if (!data?.product) {
                setProduct(null);
                setLoadState('not_found');
                return;
            }
            setProduct(data.product);
            setLoadState('ready');
        } catch (err) {
            if (err?.name === 'AbortError') return;
            setLoadState('error');
        }
    }, [id]);

    useEffect(() => {
        const controller = new AbortController();
        loadProduct(controller.signal);
        return () => controller.abort();
    }, [loadProduct]);

    useEffect(() => {
        if (loadState === 'ready' && product) {
            document.title = `${product.name_en} | Academy Shop`;
        } else if (loadState === 'not_found') {
            document.title = 'Product Not Found | Academy Shop';
        } else {
            document.title = 'Academy Shop | Shaolin & Wudang Kung-Fu School';
        }
    }, [loadState, product]);

    const images = product
        ? product.images?.length
            ? product.images
            : product.image_url
                ? [product.image_url]
                : []
        : [];
    const safeIndex = images.length > 0 ? Math.min(activeIndex, images.length - 1) : 0;
    const currentImage = images[safeIndex] || null;

    const stepImage = useCallback(
        (delta) => {
            if (images.length <= 1) return;
            setActiveIndex((prev) => (prev + delta + images.length) % images.length);
        },
        [images.length],
    );

    function handleGalleryKeyDown(e) {
        if (e.key === 'ArrowLeft') {
            e.preventDefault();
            stepImage(-1);
        } else if (e.key === 'ArrowRight') {
            e.preventDefault();
            stepImage(1);
        }
    }

    function handleTouchStart(e) {
        touchStartX.current = e.touches?.[0]?.clientX ?? null;
    }

    function handleTouchEnd(e) {
        if (touchStartX.current == null) return;
        const endX = e.changedTouches?.[0]?.clientX;
        if (typeof endX === 'number') {
            const deltaX = endX - touchStartX.current;
            if (deltaX < -40) stepImage(1);
            else if (deltaX > 40) stepImage(-1);
        }
        touchStartX.current = null;
    }

    function handleAddToCart() {
        if (!product || !product.in_stock) return;
        addItem(product.id, qty);
        setAddedNotice(true);
    }

    function handleBuyNow() {
        if (!product || !product.in_stock) return;
        addItem(product.id, qty);
        navigate('/shop/checkout');
    }

    const qtyInCart = product ? cartMap.get(product.id) || 0 : 0;

    return (
        <div className="min-h-screen bg-shaolin-black text-white pb-16">
            <ShopBar
                itemCount={itemCount}
                breadcrumbLabel={product?.name_en || (loadState === 'not_found' ? 'Not found' : 'Product')}
            />

            <div className="container mx-auto px-4 py-10">
                {loadState === 'loading' ? (
                    <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 animate-pulse" aria-busy="true">
                        <div className="lg:col-span-6 aspect-[4/3] rounded-lg bg-shaolin-dark border border-white/10" />
                        <div className="lg:col-span-6 space-y-4">
                            <div className="h-8 bg-white/10 rounded w-3/4" />
                            <div className="h-6 bg-white/5 rounded w-1/3" />
                            <div className="h-24 bg-white/5 rounded w-full" />
                            <div className="h-12 bg-white/10 rounded w-1/2" />
                        </div>
                    </div>
                ) : loadState === 'not_found' ? (
                    <div className="max-w-lg mx-auto bg-shaolin-dark border border-shaolin-gold/20 rounded-lg p-10 text-center space-y-4">
                        <h1 className="text-2xl font-bold text-shaolin-gold">Product not found</h1>
                        <p className="text-gray-400 text-sm">
                            This item may have been removed or is not currently listed in our shop.
                        </p>
                        <Link
                            to="/shop"
                            className="inline-block px-5 py-2.5 rounded bg-shaolin-gold text-shaolin-black font-bold text-sm hover:bg-yellow-500 transition-colors"
                        >
                            Back to Shop
                        </Link>
                    </div>
                ) : loadState === 'error' ? (
                    <div className="max-w-lg mx-auto bg-shaolin-dark border border-red-500/30 rounded-lg p-8 text-center space-y-4">
                        <p className="text-gray-300">Could not load this product right now.</p>
                        <div className="flex items-center justify-center gap-3">
                            <button
                                type="button"
                                onClick={() => loadProduct()}
                                className="px-5 py-2.5 rounded bg-shaolin-gold text-shaolin-black font-bold text-sm hover:bg-yellow-500 transition-colors cursor-pointer"
                            >
                                Try Again
                            </button>
                            <Link
                                to="/shop"
                                className="px-5 py-2.5 rounded border border-white/15 text-gray-200 text-sm hover:border-shaolin-gold transition-colors"
                            >
                                Back to Shop
                            </Link>
                        </div>
                    </div>
                ) : (
                    <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-start">
                        {/* Gallery */}
                        <div className="lg:col-span-6 space-y-3">
                            <div
                                tabIndex={images.length > 1 ? 0 : undefined}
                                onKeyDown={handleGalleryKeyDown}
                                onTouchStart={handleTouchStart}
                                onTouchEnd={handleTouchEnd}
                                aria-label="Product image gallery"
                                className="relative aspect-[4/3] w-full rounded-lg bg-shaolin-dark border border-shaolin-gold/20 overflow-hidden focus:outline-none focus:ring-2 focus:ring-shaolin-gold"
                            >
                                {currentImage ? (
                                    <img
                                        src={currentImage}
                                        alt={`${product.name_en} (${safeIndex + 1} of ${images.length})`}
                                        className="w-full h-full object-contain bg-shaolin-black"
                                    />
                                ) : (
                                    <div className="w-full h-full flex items-center justify-center text-shaolin-gold/35" aria-hidden="true">
                                        <svg className="w-20 h-20" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path
                                                strokeLinecap="round"
                                                strokeLinejoin="round"
                                                strokeWidth={1.5}
                                                d="M16 11V7a4 4 0 00-8 0v4M5 9h14l1 12H4L5 9z"
                                            />
                                        </svg>
                                    </div>
                                )}

                                {images.length > 1 && (
                                    <>
                                        <button
                                            type="button"
                                            onClick={() => stepImage(-1)}
                                            aria-label="Previous image"
                                            className="absolute left-3 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-shaolin-black/80 border border-white/20 text-white hover:border-shaolin-gold hover:text-shaolin-gold flex items-center justify-center cursor-pointer transition-colors"
                                        >
                                            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
                                            </svg>
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => stepImage(1)}
                                            aria-label="Next image"
                                            className="absolute right-3 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-shaolin-black/80 border border-white/20 text-white hover:border-shaolin-gold hover:text-shaolin-gold flex items-center justify-center cursor-pointer transition-colors"
                                        >
                                            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                                            </svg>
                                        </button>
                                    </>
                                )}
                            </div>

                            {images.length > 1 && (
                                <div className="flex gap-2.5 overflow-x-auto pb-1" role="list" aria-label="Product thumbnails">
                                    {images.map((imgUrl, idx) => {
                                        const active = idx === safeIndex;
                                        return (
                                            <button
                                                key={imgUrl}
                                                type="button"
                                                onClick={() => setActiveIndex(idx)}
                                                aria-label={`View image ${idx + 1}`}
                                                aria-current={active ? 'true' : undefined}
                                                className={`w-16 h-16 sm:w-20 sm:h-20 rounded-lg overflow-hidden border-2 shrink-0 cursor-pointer transition-colors ${
                                                    active
                                                        ? 'border-shaolin-gold'
                                                        : 'border-white/15 hover:border-white/40 opacity-75 hover:opacity-100'
                                                }`}
                                            >
                                                <img
                                                    src={imgUrl}
                                                    alt=""
                                                    className="w-full h-full object-cover bg-shaolin-dark"
                                                />
                                            </button>
                                        );
                                    })}
                                </div>
                            )}
                        </div>

                        {/* Product Info */}
                        <div className="lg:col-span-6 space-y-6">
                            <div className="space-y-2">
                                <div className="flex flex-wrap items-center gap-3">
                                    <span
                                        className={`inline-block text-xs font-semibold px-3 py-1 rounded-full border ${
                                            product.in_stock
                                                ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/35'
                                                : 'bg-red-500/10 text-red-400 border-red-500/40'
                                        }`}
                                    >
                                        {product.in_stock ? 'In stock' : 'Out of stock'}
                                    </span>
                                    {qtyInCart > 0 && (
                                        <span className="text-xs text-shaolin-gold">
                                            {qtyInCart} already in your cart
                                        </span>
                                    )}
                                </div>

                                <h1 className="text-3xl md:text-4xl font-bold text-white leading-tight">
                                    {product.name_en}
                                </h1>
                                {product.name_bn && (
                                    <p className="text-lg text-gray-400">{product.name_bn}</p>
                                )}
                            </div>

                            <div className="text-3xl font-bold text-shaolin-gold tabular-nums">
                                {formatTaka(product.sell_price)}
                            </div>

                            {product.description && (
                                <div className="p-4 rounded-lg bg-shaolin-dark border border-white/10">
                                    <p className="text-sm text-gray-300 leading-relaxed whitespace-pre-line">
                                        {product.description}
                                    </p>
                                </div>
                            )}

                            <div className="pt-4 border-t border-white/10 space-y-4">
                                <div className="flex items-center gap-4">
                                    <span className="text-sm font-medium text-gray-300">Quantity</span>
                                    <div className="inline-flex items-center gap-1.5">
                                        <button
                                            type="button"
                                            disabled={!product.in_stock || qty <= MIN_QTY}
                                            onClick={() => setQty((q) => clampQty(q - 1))}
                                            aria-label="Decrease quantity"
                                            className="w-10 h-10 rounded-lg bg-shaolin-dark border border-white/15 text-white hover:border-shaolin-gold disabled:opacity-40 cursor-pointer"
                                        >
                                            -
                                        </button>
                                        <span className="w-10 text-center text-base font-bold tabular-nums">
                                            {qty}
                                        </span>
                                        <button
                                            type="button"
                                            disabled={!product.in_stock || qty >= MAX_QTY}
                                            onClick={() => setQty((q) => clampQty(q + 1))}
                                            aria-label="Increase quantity"
                                            className="w-10 h-10 rounded-lg bg-shaolin-dark border border-white/15 text-white hover:border-shaolin-gold disabled:opacity-40 cursor-pointer"
                                        >
                                            +
                                        </button>
                                    </div>
                                </div>

                                <div className="flex flex-col sm:flex-row gap-3">
                                    <button
                                        type="button"
                                        disabled={!product.in_stock}
                                        onClick={handleAddToCart}
                                        className="flex-1 py-3 px-6 rounded-lg border-2 border-shaolin-gold text-shaolin-gold font-bold uppercase tracking-wide text-sm hover:bg-shaolin-gold hover:text-shaolin-black transition-colors disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                                    >
                                        {product.in_stock ? 'Add to cart' : 'Out of stock'}
                                    </button>
                                    <button
                                        type="button"
                                        disabled={!product.in_stock}
                                        onClick={handleBuyNow}
                                        className="flex-1 py-3 px-6 rounded-lg bg-shaolin-gold text-shaolin-black font-bold uppercase tracking-wide text-sm hover:bg-yellow-500 transition-colors disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                                    >
                                        Buy now
                                    </button>
                                </div>

                                {addedNotice && (
                                    <div
                                        role="status"
                                        className="p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/35 text-xs sm:text-sm text-emerald-200 flex items-center justify-between gap-3"
                                    >
                                        <span>Added to your cart.</span>
                                        <Link
                                            to="/shop/checkout"
                                            className="font-bold text-shaolin-gold hover:underline shrink-0"
                                        >
                                            Go to Checkout &rarr;
                                        </Link>
                                    </div>
                                )}
                            </div>
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
};

export default ShopProduct;
