import test from "node:test";
import assert from "node:assert/strict";
import {
  addSpeaker,
  appendFinalEvent,
  beginSocketGeneration,
  createMeeting,
  editLine,
  formatTranscript,
  ensureSpeakerSlots,
  mapDiarizeSpeaker,
  reassignLine,
  removeSpeaker,
  renameSpeaker,
  resolveSpeakerId,
  setAttribution,
  speakingSpeakerId,
} from "../js/meeting.js";
import { mockScript } from "../js/stt.js";

test("a new meeting starts with six named speaker slots", () => {
  const meeting = createMeeting();
  assert.equal(meeting.speakers.length, 6);
  assert.deepEqual(meeting.speakers.map((s) => s.name), [
    "Person 1", "Person 2", "Person 3", "Person 4", "Person 5", "Person 6",
  ]);
});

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
  assert.equal(meeting.speakers.length, 6);
});

test("six diarization ids fill the ready slots and a seventh grows the list", () => {
  const meeting = createMeeting();
  for (let id = 0; id < 6; id += 1) mapDiarizeSpeaker(meeting, id);
  assert.equal(meeting.speakers.length, 6);
  assert.equal(meeting.diarizeMap["5"], meeting.speakers[5].id);
  mapDiarizeSpeaker(meeting, 6);
  assert.equal(meeting.speakers.length, 7);
  assert.equal(meeting.speakers[6].name, "Person 7");
});

test("removing a speaker keeps the six ready slots", () => {
  const meeting = createMeeting();
  assert.equal(removeSpeaker(meeting, meeting.speakers[0].id).ok, false);
  addSpeaker(meeting);
  for (let id = 0; id <= 6; id += 1) mapDiarizeSpeaker(meeting, id);
  appendFinalEvent(meeting, {
    text: "Keep me",
    words: [{ text: "Keep", start: 0, end: 0.2, speaker: 6 }],
    start: 0,
    duration: 0.2,
  });
  const removed = meeting.speakers[6];
  const result = removeSpeaker(meeting, removed.id);
  assert.equal(result.ok, true);
  assert.equal(meeting.speakers.length, 6);
  assert.notEqual(meeting.lines[0].speakerId, removed.id);
});

test("recovered meetings with fewer speakers are padded to six", () => {
  const meeting = createMeeting({ speakers: [{ id: "a", name: "Michael", index: 1 }] });
  ensureSpeakerSlots(meeting);
  assert.equal(meeting.speakers.length, 6);
  assert.equal(meeting.speakers[0].name, "Michael");
});

test("speaking highlight clears after silence", () => {
  assert.equal(speakingSpeakerId({ speakerId: "s1", lastSpeechAt: 1000, now: 2000 }), "s1");
  assert.equal(speakingSpeakerId({ speakerId: "s1", lastSpeechAt: 1000, now: 2600 }), null);
});

test("demo script takes turns across six speakers and includes interim speaker ids", () => {
  const events = mockScript(0, false);
  const speakers = new Set();
  let sawInterimSpeaker = false;
  for (const event of events) {
    for (const word of event.words || []) speakers.add(word.speaker);
    if (!event.is_final && event.words?.[0]?.speaker !== undefined) sawInterimSpeaker = true;
  }
  assert.equal(speakers.size, 6);
  assert.equal(sawInterimSpeaker, true);
});
