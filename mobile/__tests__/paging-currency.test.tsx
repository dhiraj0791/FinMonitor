import { fireEvent, render, screen } from "@testing-library/react-native";

import { PAGE_SIZE, Pagination, pageCount, pageSlice } from "@/components/ui/Pagination";
import { CURRENCIES, formatMoney, getDisplayCurrency, setDisplayCurrency } from "@/utils/format";

jest.mock("@/services/config", () => ({
  config: { apiUrl: "https://api.example.test", error: null, isDev: true, requestTimeoutMs: 1000, currency: "INR" },
}));

describe("paging helpers", () => {
  test("10 per page; an empty list still has one page", () => {
    expect(PAGE_SIZE).toBe(10);
    expect([0, 1, 10, 11, 25].map(pageCount)).toEqual([1, 1, 1, 2, 3]);
    const rows = Array.from({ length: 25 }, (_, i) => i);
    expect(pageSlice(rows, 1)).toHaveLength(10);
    expect(pageSlice(rows, 3)).toEqual([20, 21, 22, 23, 24]);
    expect(pageSlice(rows, 99)).toEqual([20, 21, 22, 23, 24]);   // clamped to the last page
    expect(pageSlice(rows, 0)).toHaveLength(10);                  // and to the first
  });
});

describe("Pagination", () => {
  test("hidden when everything fits on one page", () => {
    render(<Pagination page={1} total={10} onChange={() => {}} />);
    expect(screen.queryByTestId("pagination")).toBeNull();
  });

  test("shows the range, round numbers and arrows; the ends are disabled", () => {
    const onChange = jest.fn();
    const { rerender } = render(<Pagination page={1} total={25} onChange={onChange} />);
    expect(screen.getByText("Showing 1–10 of 25")).toBeTruthy();
    expect(screen.getByTestId("page-prev")).toBeDisabled();
    fireEvent.press(screen.getByTestId("page-2"));
    expect(onChange).toHaveBeenCalledWith(2);
    fireEvent.press(screen.getByTestId("page-next"));
    expect(onChange).toHaveBeenLastCalledWith(2);
    rerender(<Pagination page={3} total={25} onChange={onChange} />);
    expect(screen.getByText("Showing 21–25 of 25")).toBeTruthy();
    expect(screen.getByTestId("page-next")).toBeDisabled();
    expect(screen.getByTestId("page-3").props.accessibilityState).toMatchObject({ selected: true });
  });
});

describe("display currency", () => {
  afterEach(() => setDisplayCurrency("INR"));

  test("switches the symbol only; the amount is never converted", () => {
    expect(formatMoney(1250)).toBe("₹1,250.00");
    setDisplayCurrency("USD");
    expect(getDisplayCurrency()).toBe("USD");
    expect(formatMoney(1250)).toMatch(/\$1,250\.00$/);   // US$ or $ depending on the device locale
  });

  test("ignores codes that are not offered", () => {
    setDisplayCurrency("XXX");
    expect(getDisplayCurrency()).toBe("INR");
    expect(CURRENCIES.map((c) => c.code)).toContain("INR");
  });
});
