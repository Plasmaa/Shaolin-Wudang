import React from 'react';
import { Link } from 'react-router-dom';
import CartButton from './CartButton';

const ShopBar = ({ itemCount, breadcrumbLabel = null, showCart = true }) => {
    return (
        <div className="bg-shaolin-dark/90 border-b border-shaolin-gold/15">
            <div className="container mx-auto px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                <nav aria-label="Breadcrumb" className="flex items-center gap-2 text-sm text-gray-400 min-w-0">
                    <Link
                        to="/shop"
                        className="text-shaolin-gold hover:text-yellow-400 font-medium transition-colors shrink-0"
                    >
                        Shop
                    </Link>
                    {breadcrumbLabel && (
                        <>
                            <span aria-hidden="true" className="text-gray-600">/</span>
                            <span className="text-gray-200 truncate">{breadcrumbLabel}</span>
                        </>
                    )}
                </nav>
                {showCart && <CartButton itemCount={itemCount} />}
            </div>
        </div>
    );
};

export default ShopBar;
