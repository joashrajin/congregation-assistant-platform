import { describe, expect, it } from "vitest";
import {
  buildCsv,
  csvDataUri,
  escapeCsvCell,
  escapeHtml,
  formatBranchReportPrintExport,
  formatFieldServicePrintExport,
  formatHallRotaPrintExport,
  formatPublicTalksPrintExport,
  formatSchedulePrintExport,
  formatTerritoriesPrintExport,
  formatWeekdayLabel,
  resolveCongregationName,
} from "../sp/lib/print-exports";

describe("escapeHtml", () => {
  it("escapes HTML metacharacters", () => {
    expect(escapeHtml(`<script>alert("x'&y")</script>`)).toBe(
      "&lt;script&gt;alert(&quot;x&#39;&amp;y&quot;)&lt;/script&gt;",
    );
  });

  it("handles null, undefined, and numbers", () => {
    expect(escapeHtml(null)).toBe("");
    expect(escapeHtml(undefined)).toBe("");
    expect(escapeHtml(42)).toBe("42");
  });
});

describe("escapeCsvCell", () => {
  it("neutralizes spreadsheet formula injection prefixes", () => {
    expect(escapeCsvCell("=CMD|' /C calc'!A0")).toBe("'=CMD|' /C calc'!A0");
    expect(escapeCsvCell("+1+1")).toBe("'+1+1");
    expect(escapeCsvCell("-10")).toBe("'-10");
    expect(escapeCsvCell("@SUM(1+1)")).toBe("'@SUM(1+1)");
    expect(escapeCsvCell("\t=1+1")).toBe("'\t=1+1");
    expect(escapeCsvCell("  =2+2")).toBe("'  =2+2");
  });

  it("quotes cells with commas, quotes, or newlines per RFC 4180", () => {
    expect(escapeCsvCell("Hello, world")).toBe('"Hello, world"');
    expect(escapeCsvCell('Say "hi"')).toBe('"Say ""hi"""');
    expect(escapeCsvCell("line1\nline2")).toBe('"line1\nline2"');
    expect(escapeCsvCell('=HYPERLINK("http://x","y")')).toBe(
      `"'=HYPERLINK(""http://x"",""y"")"`,
    );
  });

  it("handles plain values and nullish values", () => {
    expect(escapeCsvCell(null)).toBe("");
    expect(escapeCsvCell(undefined)).toBe("");
    expect(escapeCsvCell(12)).toBe("12");
    expect(escapeCsvCell("Normal text")).toBe("Normal text");
  });
});

describe("buildCsv and csvDataUri", () => {
  it("builds multi-line CSV and encodes a data URI", () => {
    const csv = buildCsv(["Name", "Formula"], [["Alice", "=1+1"]]);
    expect(csv).toBe("Name,Formula\nAlice,'=1+1");
    expect(csvDataUri(csv)).toBe(`data:text/csv;charset=utf-8,${encodeURIComponent(csv)}`);
  });
});

describe("resolveCongregationName", () => {
  it("returns the first row congregationName or defaults to Congregation", () => {
    expect(resolveCongregationName([])).toBe("Congregation");
    expect(resolveCongregationName([{ congregationName: "North Congregation" }])).toBe(
      "North Congregation",
    );
    expect(
      resolveCongregationName([
        { congregationName: "Primary Hall" },
        { congregationName: "Secondary Hall" },
      ]),
    ).toBe("Primary Hall");
  });
});

describe("print formatters", () => {
  it("formats weekday labels", () => {
    expect(formatWeekdayLabel(0)).toBe("Sunday");
    expect(formatWeekdayLabel(6)).toBe("Saturday");
    expect(formatWeekdayLabel(9)).toBe("Day 9");
  });

  it("formats meeting schedule with participants and empty weeks", () => {
    const result = formatSchedulePrintExport(
      [
        {
          id: 1,
          weekUid: "wk_1",
          weekDate: "JANUARY 4-10",
          bibleReading: "Genesis 1-2",
          meetingDate: "2027-01-07",
          weekendDate: "2027-01-10",
          scheduleMonth: "2027-01",
          cancelled: false,
          circuitVisit: true,
        },
        {
          id: 2,
          weekUid: "wk_2",
          weekDate: "JANUARY 11-17",
          bibleReading: null,
          meetingDate: "2027-01-14",
          weekendDate: "2027-01-17",
          scheduleMonth: "2027-01",
          cancelled: true,
          circuitVisit: false,
        },
      ],
      [
        {
          id: 10,
          weekId: 1,
          section: "ministry",
          partNumber: 4,
          title: "Starting a Conversation",
          duration: 3,
          partType: "standard",
          requiresAssistant: true,
          assignedParticipantId: 100,
          assistantParticipantId: 101,
        },
      ],
      {
        "100": { id: 100, participantUid: "p_alex", displayName: "Alex Example" },
        "101": { id: 101, participantUid: "p_sam", displayName: "Sam Sample" },
      },
    );

    expect(result.rows).toHaveLength(2);
    expect(result.rows[0]?.[0]).toBe("JANUARY 4-10 (Circuit visit)");
    expect(result.rows[0]?.[8]).toBe("Alex Example");
    expect(result.rows[0]?.[9]).toBe("Sam Sample");
    expect(result.rows[1]?.[0]).toBe("JANUARY 11-17 (Cancelled)");
    expect(result.rows[1]?.[6]).toBe("Meeting cancelled");
    expect(result.csv).toContain("JANUARY 4-10 (Circuit visit)");
  });

  it("formats S-1 branch report and attendance summary", () => {
    const result = formatBranchReportPrintExport(
      "December 2026",
      {
        totalReports: 45,
        publishersReporting: 40,
        auxiliaryPioneers: 5,
        totalHours: 150,
        totalBibleStudies: 18,
      },
      {
        periodKey: "2026-12",
        month: 12,
        year: 2026,
        state: "sent",
        sentAt: "2027-01-05T10:00:00Z",
        sentReportCount: 45,
        lateReportCount: 2,
      },
      [
        {
          weekStart: "2026-12-07",
          kind: "midweek",
          meetingDate: "2026-12-10",
          attendance: null,
          inPersonAttendance: 60,
          onlineAttendance: 12,
          skipped: false,
          skipReason: null,
          circuitVisit: false,
        },
      ],
      {
        year: 2026,
        eventDate: "2026-04-02",
        inPersonAttendance: 140,
        onlineAttendance: 20,
        attendance: 160,
        partakers: 0,
      },
    );

    expect(result.rows.some((r) => r[0] === "S-1 Summary" && r[2] === "45")).toBe(true);
    expect(result.rows.some((r) => r[0] === "Attendance (midweek)" && r[2] === "72")).toBe(true);
    expect(result.rows.some((r) => r[0] === "Memorial" && r[2] === "160")).toBe(true);
  });

  it("formats shared hall rota with congregation display names", () => {
    const result = formatHallRotaPrintExport(
      [
        {
          weekStart: "2027-01-04",
          duty: "cleaning",
          holderPeerId: "north-cong",
          localGroupLabel: "Group 1",
        },
        {
          weekStart: "2027-01-11",
          duty: "gardening",
          holderPeerId: "unknown-peer",
          localGroupLabel: null,
        },
      ],
      { "p:north-cong": "North Congregation" },
    );

    expect(result.rows[0]).toEqual(["2027-01-04", "Cleaning", "North Congregation", "Group 1"]);
    expect(result.rows[1]).toEqual(["2027-01-11", "Gardening", "unknown-peer", ""]);
  });

  it("formats public talks and away talks", () => {
    const result = formatPublicTalksPrintExport(
      [
        {
          talkDate: "2027-01-10",
          outlineNumber: 12,
          title: "Respect Authority",
          songNumber: 40,
          speakerName: "Jordan Speaker",
          speakerCongregation: "East Congregation",
          chairmanName: "Chris Chair",
          watchtowerReaderName: "Pat Reader",
          hospitalityGroup: "Group 2",
          hospitalityHostName: "Taylor Host",
          isDraft: true,
        },
      ],
      [
        {
          talkDate: "2027-01-17",
          speakerName: "Robin Away",
          hostCongregation: "West Congregation",
          outlineNumber: 33,
          title: "True Justice",
          notes: "10:00 AM",
        },
      ],
    );

    expect(result.rows).toHaveLength(2);
    expect(result.rows[0]?.[0]).toBe("Home (Draft)");
    expect(result.rows[0]?.[6]).toBe("Ch: Chris Chair · WT: Pat Reader");
    expect(result.rows[1]?.[0]).toBe("Away");
    expect(result.rows[1]?.[5]).toBe("West Congregation");
  });

  it("formats field service arrangements and group visits", () => {
    const result = formatFieldServicePrintExport(
      [
        {
          groupLabel: "Group 1",
          weekday: 6,
          startTime: "09:00",
          locationLabel: "Kingdom Hall",
          locationNotes: "Main gate",
          meetingType: "weekend",
          active: true,
        },
      ],
      [
        {
          groupLabel: "Group 1",
          visitDate: "2027-01-12",
          endDate: "2027-01-17",
          overseerName: "Morgan Overseer",
          status: "scheduled",
          notes: null,
        },
      ],
    );

    expect(result.rows[0]?.[1]).toBe("Saturday");
    expect(result.rows[1]?.[1]).toBe("2027-01-12 to 2027-01-17");
  });

  it("formats territory record sheet and neutralizes dangerous notes", () => {
    const result = formatTerritoriesPrintExport([
      {
        code: "T-01",
        label: "Central Park",
        category: "residential",
        assigneeName: null,
        checkedOutDate: null,
        dueDate: null,
        lastWorkedDate: "2026-11-10",
        notes: "=SUM(A1:A5)",
      },
    ]);

    expect(result.rows[0]?.[3]).toBe("Unassigned");
    expect(result.csv).toContain("'=SUM(A1:A5)");
  });
});
