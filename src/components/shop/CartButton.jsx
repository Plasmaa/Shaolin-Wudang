import React from 'react';
import { Link } from 'react-router-dom';

const CartButton = ({ itemCount, className = '' }) => {
    return (
        <Link
            to="/shop/checkout"
            aria-label={`View cart and checkout (${itemCount} ${itemCount === 1 ? 'item' : 'items'})`}
            className={`inline-flex items-center gap-2.5 px-4 py-2.5 rounded-lg bg-shaolin-gold text-shaolin-black font-bold text-sm hover:bg-yellow-500 transition-colors ${className}`}
        >
            <svg className="w-5 h-5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M16 11V7a4 4 0 00-8 0v4M5 9h14l1 12H4L5 9z"
                />
            </svg>
            <span>Cart</span>
            <span className="inline-flex items-center justify-center min-w-6 h-6 px-1.5 rounded-full bg-shaolin-black text-shaolin-gold text-xs font-bold tabular-nums">
                {itemCount}
            </span>
        </Link>
    );
};

export default CartButton;
