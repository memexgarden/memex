// @vitest-environment node
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createIdleSleepController,
  listenServerWithSocketActivation,
  resolveServerListenTarget,
} from "./runtime-idle-sleep";

describe("runtime idle deadline", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("moves the deadline after activity and stops only the selected controller", () => {
    const fired: number[] = [];
    const first = createIdleSleepController({
      idleMinutes: 1,
      onIdle: () => fired.push(1),
    });
    const second = createIdleSleepController({
      idleMinutes: 1,
      onIdle: () => fired.push(2),
    });
    first.start();
    second.start();
    vi.advanceTimersByTime(30_000);
    first.stop();
    second.noteActivity();
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(59_999);
    expect(fired).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(fired).toEqual([2]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("waits for active work, then checks pending work without resetting idle time", () => {
    let pending = true;
    let idle = false;
    const controller = createIdleSleepController({
      idleMinutes: 1,
      hasPendingWork: () => pending,
      onIdle: () => {
        idle = true;
      },
    });
    controller.start();
    const finish = controller.beginActive();
    const checked = controller.beginWorkCheck();
    finish();
    finish();
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(60_000);
    checked(false);
    vi.advanceTimersByTime(0);
    expect(idle).toBe(false);
    pending = false;
    vi.advanceTimersByTime(1_000);
    expect(idle).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("cannot restart a stopped timer when an active request finishes", () => {
    const controller = createIdleSleepController({
      idleMinutes: 1,
      onIdle: () => {
        throw new Error("Stopped controller went idle");
      },
    });
    controller.start();
    const finish = controller.beginActive();
    controller.stop();
    finish();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("listenServerWithSocketActivation", () => {
  it("binds the requested host when given and keeps wildcard binding when omitted", async () => {
    const loopback = http.createServer();
    const wildcard = http.createServer();
    try {
      await new Promise<void>((resolve) => {
        listenServerWithSocketActivation(
          loopback,
          { port: 0, host: "127.0.0.1", env: {}, pid: process.pid },
          () => resolve(),
        );
      });
      expect((loopback.address() as AddressInfo).address).toBe("127.0.0.1");

      await new Promise<void>((resolve) => {
        listenServerWithSocketActivation(
          wildcard,
          { port: 0, env: {}, pid: process.pid },
          () => resolve(),
        );
      });
      expect((wildcard.address() as AddressInfo).address).not.toBe("127.0.0.1");
    } finally {
      await Promise.all([
        new Promise<void>((resolve) => loopback.close(() => resolve())),
        new Promise<void>((resolve) => wildcard.close(() => resolve())),
      ]);
    }
  });

  it("uses the passed socket-activation fd even when a host is configured", () => {
    expect(
      resolveServerListenTarget({
        port: 8082,
        host: "127.0.0.1",
        env: { LISTEN_FDS: "1", LISTEN_PID: String(process.pid) },
        pid: process.pid,
      }),
    ).toEqual({ kind: "fd", fd: 3 });
  });
});
