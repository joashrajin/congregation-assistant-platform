import { describe, expect, it } from "vitest";
import type { RouteResponse } from "spacepress/server";
import {
  MOBILE_SECURITY_HEADERS,
  buildMobileTerminology,
  parseMobileDateRange,
} from "../sp/lib/mobile-http";

function asJsonResponse(res: RouteResponse): {
  status?: number;
  headers?: Record<string, string>;
  body?: string;
} {
  if ("body" in res && typeof res.body === "string") {
    return res;
  }
  throw new Error("Expected JSON object RouteResponse");
}

function makeQuery(params: Record<string, string | null | undefined>) {
  return {
    get(name: string): string | null | undefined {
      return params[name];
    },
  };
}

describe("parseMobileDateRange", () => {
  const fixedNowMs = Date.parse("2026-06-01T12:00:00.000Z");

  it("defaults to today and 90 days ahead from a single timestamp", () => {
    const result = parseMobileDateRange(makeQuery({}), fixedNowMs);
    expect(result).toEqual({
      ok: true,
      range: {
        today: "2026-06-01",
        fromDate: "2026-06-01",
        toDate: "2026-08-30",
      },
      error: null,
    });
  });

  it("computes today and 90-day end date consistently at the end of a UTC day", () => {
    const endOfDayMs = Date.parse("2026-06-01T23:59:59.999Z");
    const result = parseMobileDateRange(makeQuery({}), endOfDayMs);
    expect(result).toEqual({
      ok: true,
      range: {
        today: "2026-06-01",
        fromDate: "2026-06-01",
        toDate: "2026-08-30",
      },
      error: null,
    });
  });

  it("trims whitespace around explicit from and to parameters", () => {
    const result = parseMobileDateRange(
      makeQuery({ from: "  2026-07-01 \t", to: "\n 2026-07-31  " }),
      fixedNowMs,
    );
    expect(result).toEqual({
      ok: true,
      range: {
        today: "2026-06-01",
        fromDate: "2026-07-01",
        toDate: "2026-07-31",
      },
      error: null,
    });
  });

  it("treats blank whitespace parameters as missing and applies defaults", () => {
    const result = parseMobileDateRange(
      makeQuery({ from: "   ", to: "\t  " }),
      fixedNowMs,
    );
    expect(result).toEqual({
      ok: true,
      range: {
        today: "2026-06-01",
        fromDate: "2026-06-01",
        toDate: "2026-08-30",
      },
      error: null,
    });
  });

  it("allows partial date parameters and equal from/to dates", () => {
    const onlyFrom = parseMobileDateRange(
      makeQuery({ from: "2026-06-15" }),
      fixedNowMs,
    );
    expect(onlyFrom).toEqual({
      ok: true,
      range: {
        today: "2026-06-01",
        fromDate: "2026-06-15",
        toDate: "2026-08-30",
      },
      error: null,
    });

    const sameDay = parseMobileDateRange(
      makeQuery({ from: "2026-06-15", to: "2026-06-15" }),
      fixedNowMs,
    );
    expect(sameDay).toEqual({
      ok: true,
      range: {
        today: "2026-06-01",
        fromDate: "2026-06-15",
        toDate: "2026-06-15",
      },
      error: null,
    });
  });

  it("returns HTTP 400 clm_invalid_date_range for invalid ISO dates", () => {
    const invalidInputs = [
      { from: "2026-6-1", to: "2026-07-01" },
      { from: "not-a-date", to: "2026-07-01" },
      { from: "2026-06-01", to: "2026-13-01" },
      { from: "2026-06-01", to: "2026/07/01" },
    ];

    for (const input of invalidInputs) {
      const result = parseMobileDateRange(makeQuery(input), fixedNowMs);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.range).toBeNull();
        const response = asJsonResponse(result.error);
        expect(response.status).toBe(400);
        expect(response.headers).toEqual(MOBILE_SECURITY_HEADERS);
        expect(JSON.parse(response.body ?? "")).toEqual({
          code: "clm_invalid_date_range",
          message: "from and to must be valid YYYY-MM-DD dates with from <= to.",
          data: { status: 400 },
        });
      }
    }
  });

  it("returns HTTP 400 clm_invalid_date_range for inverted ranges", () => {
    const invertedCases = [
      { from: "2026-08-01", to: "2026-07-31" },
      { to: "2026-05-31" }, // default from (2026-06-01) > to
      { from: "2026-09-01" }, // from > default to (2026-08-30)
    ];

    for (const input of invertedCases) {
      const result = parseMobileDateRange(makeQuery(input), fixedNowMs);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.range).toBeNull();
        const response = asJsonResponse(result.error);
        expect(response.status).toBe(400);
        expect(JSON.parse(response.body ?? "")).toEqual({
          code: "clm_invalid_date_range",
          message: "from and to must be valid YYYY-MM-DD dates with from <= to.",
          data: { status: 400 },
        });
      }
    }
  });
});

describe("buildMobileTerminology", () => {
  it("returns default terminology when workspace_settings is missing", () => {
    const expected = {
      midweekMeetingDay: "thursday",
      midweekMeetingDayLabel: "Thursday",
      midweekMeetingLabel: "Thursday meeting",
      weekendMeetingDay: "sunday",
      weekendMeetingDayLabel: "Sunday",
      weekendMeetingLabel: "Sunday meeting",
      publicTalkLabel: "Public talk",
    };

    expect(buildMobileTerminology(undefined)).toEqual(expected);
    expect(buildMobileTerminology(null)).toEqual(expected);
    expect(buildMobileTerminology()).toEqual(expected);
  });

  it("formats custom workspace_settings labels into the 7-field terminology payload", () => {
    expect(
      buildMobileTerminology({
        midweekMeetingDay: "tuesday",
        weekendMeetingDay: "saturday",
        publicTalkLabel: "Bible discourse",
      }),
    ).toEqual({
      midweekMeetingDay: "tuesday",
      midweekMeetingDayLabel: "Tuesday",
      midweekMeetingLabel: "Tuesday meeting",
      weekendMeetingDay: "saturday",
      weekendMeetingDayLabel: "Saturday",
      weekendMeetingLabel: "Saturday meeting",
      publicTalkLabel: "Bible discourse",
    });
  });
});
