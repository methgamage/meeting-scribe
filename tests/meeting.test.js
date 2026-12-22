import test from "node:test";
import assert from "node:assert/strict";
import {
  addSpeaker,
  appendFinalEvent,
  beginSocketGeneration,
  createMeeting,
  editLine,
  formatTranscript,
  mapDiarizeSpeaker,
  reassignLine,
  removeSpeaker,
  renameSpeaker,
  resolveSpeakerId,
  setAttribution,
} from "../js/meeting.js";

test("rename updates speaker identity used by every line", () => {
  const meeting = createMeeting();
  const speaker = meeting.speakers[0];
  appendFinalEvent(meeting, {
    text: "Hello there",
    words: [{ text: "Hello", start: 0, end: 0.2, speaker: 0 }, { text: "there", start: 0.2, end: 0.5, speaker: 0 }],
    start: 0,
    duration: 0.5,
  });
  renameSpeaker(meeting, speaker.id, "Michael");
  const text = formatTranscript(meeting);
  assert.match(text, /Michael/);
  assert.equal(meeting.lines[0].speakerId, speaker.id);
});

test("manual attribution overrides diarization until Auto", () => {
  const meeting = createMeeting();
  const second = meeting.speakers[1];
  setAttribution(meeting, second.id);
  appendFinalEvent(meeting, {
    text: "This is mine",
    words: [{ text: "This", start: 0, end: 0.2, speaker: 0 }],
    start: 0,
    duration: 0.4,
  });
  assert.equal(meeting.lines[0].speakerId, second.id);
  setAttribution(meeting, "auto");
  appendFinalEvent(meeting, {
    text: "Back to auto",
    words: [{ text: "Back", start: 1, end: 1.2, speaker: 0 }],
    start: 1,
    duration: 0.3,
  });
  assert.equal(meeting.lines[1].speakerId, meeting.speakers[0].id);
});

test("a line can be reassigned and edited", () => {
  const meeting = createMeeting();
  appendFinalEvent(meeting, {
    text: "Original",
    words: [{ text: "Original", start: 0, end: 0.4, speaker: 0 }],
    start: 0,
    duration: 0.4,
  });
  reassignLine(meeting, meeting.lines[0].id, meeting.speakers[1].id);
  editLine(meeting, meeting.lines[0].id, "Corrected");
  assert.equal(meeting.lines[0].speakerId, meeting.speakers[1].id);
  assert.equal(meeting.lines[0].text, "Corrected");
});

test("reconnect remaps reset diarization ids onto existing speakers", () => {
  const meeting = createMeeting();
  appendFinalEvent(meeting, {
    text: "First speaker",
    words: [{ text: "First", start: 0, end: 0.3, speaker: 0 }],
    start: 0,
    duration: 0.3,
  });
  appendFinalEvent(meeting, {
    text: "Second speaker",
    words: [{ text: "Second", start: 1, end: 1.3, speaker: 1 }],
    start: 1,
    duration: 0.3,
  });
  const firstId = meeting.lines[0].speakerId;
  const secondId = meeting.lines[1].speakerId;
  beginSocketGeneration(meeting, { reconnected: true });
  const remappedFirst = resolveSpeakerId(meeting, 1, { reconnected: true });
  const remappedSecond = resolveSpeakerId(meeting, 0, { reconnected: true });
  assert.equal(remappedFirst, secondId);
  assert.equal(remappedSecond, firstId);
  assert.equal(meeting.speakers.length, 2);
});

test("new diarization ids create speakers only when needed", () => {
  const meeting = createMeeting();
  mapDiarizeSpeaker(meeting, 0);
  mapDiarizeSpeaker(meeting, 1);
  mapDiarizeSpeaker(meeting, 2);
  assert.equal(meeting.speakers.length, 3);
  assert.equal(meeting.speakers[2].name, "Person 3");
});

test("removing a speaker reassigns their lines", () => {
  const meeting = createMeeting();
  addSpeaker(meeting);
  appendFinalEvent(meeting, {
    text: "Keep me",
    words: [{ text: "Keep", start: 0, end: 0.2, speaker: 2 }],
    start: 0,
    duration: 0.2,
  });
  const removed = meeting.speakers[2];
  const result = removeSpeaker(meeting, removed.id);
  assert.equal(result.ok, true);
  assert.notEqual(meeting.lines[0].speakerId, removed.id);
});
