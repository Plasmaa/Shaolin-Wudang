import { useCallback, useEffect, useMemo, useState } from 'react';
import { CART_STORAGE_KEY, clampQty } from './format';

const CART_EVENT = 'shop:cart-updated';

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
        window.dispatchEvent(new CustomEvent(CART_EVENT));
    } catch {
        // Ignore storage quota / private browsing errors
    }
}

export function useCart() {
    const [cart, setCartState] = useState(readStoredCart);

    useEffect(() => {
        const syncFromStorage = () => {
            setCartState(readStoredCart());
        };
        const onStorage = (e) => {
            if (e.key === null || e.key === CART_STORAGE_KEY) {
                syncFromStorage();
            }
        };
        window.addEventListener('storage', onStorage);
        window.addEventListener(CART_EVENT, syncFromStorage);
        return () => {
            window.removeEventListener('storage', onStorage);
            window.removeEventListener(CART_EVENT, syncFromStorage);
        };
    }, []);

    const updateCart = useCallback((updater) => {
        const current = readStoredCart();
        const next = typeof updater === 'function' ? updater(current) : updater;
        writeStoredCart(next);
        setCartState(next);
    }, []);

    const addItem = useCallback(
        (productId, qty = 1) => {
            const pid = Number(productId);
            if (!Number.isInteger(pid) || pid <= 0) return;
            const addQty = clampQty(qty);
            updateCart((prev) => {
                const existing = prev.find((line) => line.product_id === pid);
                if (existing) {
                    return prev.map((line) =>
                        line.product_id === pid
                            ? { ...line, qty: clampQty(line.qty + addQty) }
                            : line,
                    );
                }
                return [...prev, { product_id: pid, qty: addQty }];
            });
        },
        [updateCart],
    );

    const updateQty = useCallback(
        (productId, delta) => {
            updateCart((prev) =>
                prev.map((line) =>
                    line.product_id === productId
                        ? { ...line, qty: clampQty(line.qty + delta) }
                        : line,
                ),
            );
        },
        [updateCart],
    );

    const removeItem = useCallback(
        (productId) => {
            updateCart((prev) => prev.filter((line) => line.product_id !== productId));
        },
        [updateCart],
    );

    const clearCart = useCallback(() => {
        updateCart([]);
    }, [updateCart]);

    const retainProductIds = useCallback(
        (validIds) => {
            const set = validIds instanceof Set ? validIds : new Set(validIds);
            updateCart((prev) => {
                const filtered = prev.filter((line) => set.has(line.product_id));
                return filtered.length === prev.length ? prev : filtered;
            });
        },
        [updateCart],
    );

    const cartMap = useMemo(
        () => new Map(cart.map((c) => [c.product_id, c.qty])),
        [cart],
    );

    const itemCount = useMemo(
        () => cart.reduce((sum, line) => sum + line.qty, 0),
        [cart],
    );

    return {
        cart,
        cartMap,
        itemCount,
        addItem,
        updateQty,
        removeItem,
        clearCart,
        retainProductIds,
    };
}
