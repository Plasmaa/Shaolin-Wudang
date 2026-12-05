import React, { useCallback, useEffect, useState } from 'react';
import CartButton from '../components/shop/CartButton';
import ProductCard from '../components/shop/ProductCard';
import ShopBar from '../components/shop/ShopBar';
import { useCart } from '../components/shop/useCart';

const Shop = () => {
    const [products, setProducts] = useState([]);
    const [loadState, setLoadState] = useState('loading'); // 'loading' | 'ready' | 'error'
    const { cartMap, itemCount, addItem, retainProductIds } = useCart();

    useEffect(() => {
        document.title = 'Academy Shop | Shaolin & Wudang Kung-Fu School';
    }, []);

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
            retainProductIds(new Set(items.map((p) => p.id)));
            setLoadState('ready');
        } catch (err) {
            if (err?.name === 'AbortError') return;
            setLoadState('error');
        }
    }, [retainProductIds]);

    useEffect(() => {
        const controller = new AbortController();
        loadProducts(controller.signal);
        return () => controller.abort();
    }, [loadProducts]);

    return (
        <div className="min-h-screen bg-shaolin-black text-white pb-24 sm:pb-12">
            {/* Hero Banner */}
            <section className="bg-shaolin-dark py-12 border-b border-shaolin-gold/20">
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

            <ShopBar itemCount={itemCount} />

            <div className="container mx-auto px-4 py-10">
                {loadState === 'loading' ? (
                    <div
                        className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6"
                        aria-busy="true"
                        aria-label="Loading products"
                    >
                        {[1, 2, 3, 4, 5, 6].map((n) => (
                            <div
                                key={n}
                                className="bg-shaolin-dark rounded-lg border border-shaolin-gold/10 overflow-hidden animate-pulse"
                            >
                                <div className="aspect-[4/3] bg-shaolin-black" />
                                <div className="p-5 space-y-3">
                                    <div className="h-5 bg-white/10 rounded w-3/4" />
                                    <div className="h-4 bg-white/5 rounded w-1/2" />
                                    <div className="h-9 bg-white/10 rounded w-full mt-4" />
                                </div>
                            </div>
                        ))}
                    </div>
                ) : loadState === 'error' ? (
                    <div className="bg-shaolin-dark border border-red-500/30 rounded-lg p-8 text-center space-y-4 max-w-lg mx-auto">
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
                    <div className="bg-shaolin-dark border border-shaolin-gold/15 rounded-lg p-12 text-center space-y-2 max-w-lg mx-auto">
                        <h2 className="text-xl font-bold text-white">No products available yet</h2>
                        <p className="text-gray-400 text-sm">
                            Please check back soon or contact our Dhaka head branch at 01777-449977.
                        </p>
                    </div>
                ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6">
                        {products.map((product) => (
                            <ProductCard
                                key={product.id}
                                product={product}
                                qtyInCart={cartMap.get(product.id) || 0}
                                onAddToCart={(pid) => addItem(pid, 1)}
                            />
                        ))}
                    </div>
                )}
            </div>

            {itemCount > 0 && (
                <div className="sm:hidden fixed bottom-0 inset-x-0 z-40 bg-shaolin-dark border-t border-shaolin-gold/25 p-3">
                    <CartButton itemCount={itemCount} className="w-full justify-between" />
                </div>
            )}
        </div>
    );
};

export default Shop;
