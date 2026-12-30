import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { ThirdWheelSession, type SessionSnapshot } from "../lib/client/session";

type Listener = (event: { data?: string }) => void;

const KEY_URL = "/api/soniox/temporary-key";
const saved = new Map<string, PropertyDescriptor | undefined>();
let askForMic: () => Promise<unknown>;
let openMics = 0;
let keyRequests = 0;
let keyStatus = 200;
let sockets: FakeSocket[] = [];
let last: SessionSnapshot;

class FakeSocket {
  static OPEN = 1;
  readyState = 1;
  private listeners: Record<string, Listener[]> = {};
  constructor() {
    sockets.push(this);
    queueMicrotask(() => this.emit("open"));
  }
  addEventListener(type: string, listener: Listener) {
    (this.listeners[type] ??= []).push(listener);
  }
  emit(type: string, data?: string) {
    for (const listener of this.listeners[type] ?? []) listener({ data });
  }
  send() {}
  close() {
    this.readyState = 3;
  }
}

const node = () => ({ connect() {}, disconnect() {}, gain: {}, port: { postMessage() {} } });

function stub(name: string, value: unknown) {
  saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}

function openMic() {
  openMics += 1;
  return { getTracks: () => [{ stop: () => (openMics -= 1) }] };
}

beforeEach(() => {
  openMics = 0;
  keyRequests = 0;
  keyStatus = 200;
  sockets = [];
  askForMic = async () => openMic();
  stub("window", globalThis);
  stub("navigator", { mediaDevices: { getUserMedia: () => askForMic() } });
  stub("AudioContext", class {
    audioWorklet = { addModule: async () => {} };
    createMediaStreamSource = node;
    createGain = node;
    close = async () => {};
  });
  stub("AudioWorkletNode", class { constructor() { return node(); } });
  stub("WebSocket", FakeSocket);
  stub("fetch", async (url: string) => {
    if (url === KEY_URL) keyRequests += 1;
    return Response.json({ apiKey: "temp-test" }, { status: keyStatus });
  });
});

afterEach(() => {
  for (const [name, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
  saved.clear();
});

const newSession = () => new ThirdWheelSession((snapshot) => (last = snapshot));

describe("starting to listen", () => {
  it("asks for no key when the microphone is declined", async () => {
    askForMic = async () => {
      throw new Error("declined");
    };
    await newSession().start();
    assert.equal(keyRequests, 0);
    assert.equal(last.phase, "idle");
    assert.ok(last.error);
  });

  it("says when the daily limit is used up", async () => {
    keyStatus = 429;
    await newSession().start();
    assert.match(last.error ?? "", /demo limit is used up. Come back tomorrow/);
    assert.equal(openMics, 0);
  });

  it("lets go of everything when stopped during the microphone prompt", async () => {
    let answer = () => {};
    askForMic = () => new Promise((resolve) => (answer = () => resolve(openMic())));
    const session = newSession();
    const starting = session.start();
    session.stop();
    answer();
    await starting;
    assert.equal(openMics, 0);
    assert.equal(keyRequests, 0);
    assert.equal(last.error, null);
  });

  it("can start again after speech recognition disconnects", async () => {
    const session = newSession();
    await session.start();
    assert.equal(openMics, 1);
    sockets[0]!.emit("close");
    assert.equal(openMics, 0);
    assert.equal(last.phase, "idle");
    assert.ok(last.error);

    await session.start();
    sockets[0]!.emit("error");
    assert.equal(last.phase, "listening");
    assert.equal(keyRequests, 2);
    session.stop();
    assert.equal(openMics, 0);
  });
});
