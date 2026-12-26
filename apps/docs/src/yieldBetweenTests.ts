import { afterEach } from "vitest";

const nextTurn = setImmediate;

afterEach(() => new Promise<void>((resolve) => nextTurn(resolve)));
