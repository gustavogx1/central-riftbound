import { describe, expect, it } from "vitest";
import { computeCustomMeta, parseEventIds } from "./custom-meta";
import type { LegendInfo } from "./queries";

describe("parseEventIds", () => {
  it("lê ids positivos e negativos (TopDeck), sem duplicados", () => {
    expect(parseEventIds("100, -5, 100, abc, 0, 200")).toEqual([100, -5, 200]);
    expect(parseEventIds(["10", "20,10"])).toEqual([10, 20]);
    expect(parseEventIds(undefined)).toEqual([]);
  });
});

describe("computeCustomMeta", () => {
  const legends = new Map<string, LegendInfo>([
    ["jinx", { slug: "jinx", champion: "Jinx", title: "Loose Cannon", domains: ["Fury"], cardId: "ogn-1" }],
    ["riven", { slug: "riven", champion: "Riven", title: "The Exile", domains: ["Calm"], cardId: "unl-1" }],
  ]);

  it("calcula poder, win rate, conversão e matchups para os eventos escolhidos", () => {
    const entries = [
      ...Array.from({ length: 10 }, (_, i) => ({ eventId: 1, legend: "jinx", rank: i + 1, fieldSize: 20 })),
      ...Array.from({ length: 10 }, (_, i) => ({ eventId: 1, legend: "riven", rank: 11 + i, fieldSize: 20 })),
    ];
    const { stats, matchups } = computeCustomMeta({
      eventCount: 1,
      matchRows: [
        { legend: "jinx", wins: 18, losses: 6, draws: 0 },
        { legend: "riven", wins: 6, losses: 18, draws: 0 },
      ],
      matchupRows: [
        { legend: "jinx", opponent: "riven", wins: 18, losses: 6, draws: 0 },
        { legend: "riven", opponent: "jinx", wins: 6, losses: 18, draws: 0 },
      ],
      entries,
      legends,
    });
    expect(stats.map((s) => s.slug)).toEqual(["jinx", "riven"]);
    expect(stats[0]!.power).toBe(100);
    expect(stats[0]!.tier).toBe("S");
    expect(stats[0]!.winRate).toBeCloseTo(0.75);
    expect(stats[0]!.prevPower).toBeNull();
    expect(matchups).toHaveLength(2);
  });
});
