/** Reserve room for the response and the next steps in a known window. */
export const WINDOW_SHARE = 0.75;
export const MIN_FOLD_BUDGET = 10_000;
export const DEFAULT_FOLD_BUDGET = 150_000;

/** @param {unknown} value @returns {value is number} */
export function isFoldBudget(value) {
    return typeof value === "number" && Number.isSafeInteger(value) && (value === 0 || value >= MIN_FOLD_BUDGET);
}

/** Keep the requested threshold even when a smaller model temporarily
 * limits it. A null override follows the default, zero disables folding.
 * @param {number} defaultBudget @param {number | null} override @param {number | null} window */
export function folding(defaultBudget, override, window) {
    const requested = override ?? defaultBudget;
    const effective = window === null ? requested : Math.min(requested, Math.max(1, Math.floor(window * WINDOW_SHARE)));
    return { defaultBudget, override, window, effective };
}

export const FOLD_PRESETS = [50_000, 100_000, 150_000, 250_000, 500_000];

/** Keep custom thresholds exact. @param {number} n */
export function foldLabel(n) {
    return n === 0 ? "Never" : n % 1000 === 0 ? (n / 1000) + "k" : n.toLocaleString();
}
