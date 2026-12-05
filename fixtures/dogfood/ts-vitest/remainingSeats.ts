export function remainingSeats(capacity: number, reserved: number): number {
  return Math.max(0, capacity - reserved);
}
