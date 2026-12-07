import { describe, expect, it } from "vitest";
import { createSimulator, SimulatedApplicationError } from "../src/apply-worker-core.js";

const data = { userId: "alice", applicationId: 1, generation: 1 };

function sequence(...values: number[]) {
  return () => {
    const v = values.shift();
    if (v === undefined) throw new Error("rng exhausted");
    return v;
  };
}

describe("simulated application", () => {
  it("waits between 200 and 800 ms", async () => {
    const waits: number[] = [];
    const wait = async (ms: number) => void waits.push(ms);

    await createSimulator({ rng: sequence(0, 0.5), wait })(data);
    await createSimulator({ rng: sequence(0.9999, 0.5), wait })(data);

    expect(waits).toEqual([200, 800]);
  });

  it("fails when the roll is under 10%", async () => {
    const wait = async () => {};

    await expect(createSimulator({ rng: sequence(0.5, 0.05), wait })(data)).rejects.toBeInstanceOf(
      SimulatedApplicationError,
    );
    await expect(createSimulator({ rng: sequence(0.5, 0.1), wait })(data)).resolves.toBeUndefined();
  });
});
