import { expect, test } from "vitest";
import { remainingSeats } from "../remainingSeats";

test("overbooking leaves zero seats", () => {
  expect(remainingSeats(4, 5)).toBe(0);
});
