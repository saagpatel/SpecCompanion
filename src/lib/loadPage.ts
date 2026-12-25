import { lazy } from "react";
import type { ComponentType } from "react";

/** A page whose code did not arrive. React keeps that first failure, so only a reload helps. */
export class PageNotLoaded extends Error {
  /** What the browser said, for the log. */
  readonly reason: unknown;

  constructor(reason: unknown) {
    super("This page could not be loaded.");
    this.name = "PageNotLoaded";
    this.reason = reason;
  }
}

export function loadPage(load: () => Promise<ComponentType>) {
  return lazy(() =>
    load().then(
      (page) => ({ default: page }),
      (reason: unknown) => {
        throw new PageNotLoaded(reason);
      },
    ),
  );
}
