import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { News } from "./news.js";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it("tells at once, and once more for all that changes soon after", () => {
    const news = new News(250);
    const heard = vi.fn();
    const leave = news.listen(heard);
    news.changed();
    expect(heard).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 5; i++) news.changed();
    expect(heard).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(250);
    expect(heard).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(1000);
    expect(heard).toHaveBeenCalledTimes(2);
    news.changed();
    expect(heard).toHaveBeenCalledTimes(3);
    leave();
    vi.advanceTimersByTime(250);
    news.changed();
    expect(heard).toHaveBeenCalledTimes(3);
});

it("tells the rest when one listener fails, and nobody once closed", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const news = new News();
    const heard = vi.fn();
    news.listen(() => { throw new Error("gone"); });
    news.listen(heard);
    news.changed();
    news.changed();
    expect(heard).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledOnce();
    news.close();
    vi.advanceTimersByTime(1000);
    expect(heard).toHaveBeenCalledTimes(1);
    warn.mockRestore();
});
