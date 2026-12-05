import React from 'react';
import { Link } from 'react-router-dom';
import { MAX_QTY, formatTaka } from './format';

const ProductCard = ({ product, qtyInCart, onAddToCart }) => {
    const outOfStock = !product.in_stock;
    const productHref = `/shop/p/${product.id}`;

    return (
        <article className="flex flex-col bg-shaolin-dark rounded-lg overflow-hidden border border-shaolin-gold/15 hover:border-shaolin-gold/50 transition-colors duration-300">
            <Link to={productHref} className="block group focus:outline-none">
                <div className="aspect-[4/3] w-full bg-shaolin-black overflow-hidden relative">
                    {product.image_url ? (
                        <img
                            src={product.image_url}
                            alt={product.name_en}
                            loading="lazy"
                            decoding="async"
                            className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                        />
                    ) : (
                        <div className="w-full h-full flex items-center justify-center text-shaolin-gold/35" aria-hidden="true">
                            <svg className="w-14 h-14" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                    strokeWidth={1.5}
                                    d="M16 11V7a4 4 0 00-8 0v4M5 9h14l1 12H4L5 9z"
                                />
                            </svg>
                        </div>
                    )}
                    <span
                        className={`absolute top-3 right-3 text-xs font-semibold px-2.5 py-1 rounded-full border ${
                            outOfStock
                                ? 'bg-shaolin-black/90 text-red-400 border-red-500/40'
                                : 'bg-shaolin-black/85 text-emerald-300 border-emerald-500/35'
                        }`}
                    >
                        {outOfStock ? 'Out of stock' : 'In stock'}
                    </span>
                </div>

                <div className="p-5 pb-3 space-y-1">
                    <h2 className="text-lg font-bold text-white leading-snug group-hover:text-shaolin-gold transition-colors">
                        {product.name_en}
                    </h2>
                    {product.name_bn && (
                        <p className="text-sm text-gray-400">{product.name_bn}</p>
                    )}
                </div>
            </Link>

            <div className="px-5 pb-5 mt-auto pt-3 border-t border-white/10 flex items-center justify-between gap-3">
                <span className="text-xl font-bold text-shaolin-gold tabular-nums">
                    {formatTaka(product.sell_price)}
                </span>
                <button
                    type="button"
                    disabled={outOfStock || qtyInCart >= MAX_QTY}
                    onClick={() => onAddToCart(product.id)}
                    className="px-4 py-2 rounded bg-shaolin-gold text-shaolin-black font-bold text-xs uppercase tracking-wider hover:bg-yellow-500 transition-colors disabled:bg-white/10 disabled:text-gray-400 disabled:cursor-not-allowed cursor-pointer"
                >
                    {outOfStock
                        ? 'Out of stock'
                        : qtyInCart > 0
                            ? `In Cart (${qtyInCart})`
                            : 'Add to cart'}
                </button>
            </div>
        </article>
    );
};

export default ProductCard;
