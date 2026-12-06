import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";

import { DeckView } from "./DeckView";
import { TerminalView } from "./TerminalView";
import { useLivingMap } from "./useLivingMap";
import "./livingMap.css";

export type LivingMapView = "terminal" | "deck";

function BrandMark({ lit }: { readonly lit: boolean }) {
  const white = "#ffffff";
  const red = "#e0533f";
  const cells: ReadonlyArray<readonly [number, number, string, number]> = [
    [9, 9, white, 1],
    [28.2, 9, white, 1],
    [47.4, 9, white, 1],
    [9, 18.6, white, 0.92],
    [47.4, 18.6, white, 0.92],
    [18.6, 18.6, red, 0.7],
    [37.8, 18.6, red, 0.7],
    [18.6, 28.2, white, 0.84],
    [37.8, 28.2, white, 0.84],
    [28.2, 28.2, red, lit ? 1 : 0.25],
    [9, 37.8, red, 0.7],
    [47.4, 37.8, red, 0.7],
    [18.6, 47.4, white, 0.68],
    [37.8, 47.4, white, 0.68],
  ];
  return (
    <svg width="22" height="22" viewBox="0 0 64 64" aria-hidden="true">
      <rect width="64" height="64" rx="15" fill="var(--lm-brand)" />
      {cells.map(([x, y, fill, opacity]) => (
        <rect
          key={`${x}-${y}`}
          x={x}
          y={y}
          width="8"
          height="8"
          rx="2"
          fill={fill}
          opacity={opacity}
        />
      ))}
    </svg>
  );
}

function Clock() {
  const [now, setNow] = useState(() => new Date());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- ticks the wall clock shown in the top bar once a second
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <span data-lm="clock" aria-label="Local time">
      {now.toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hourCycle: "h23",
      })}
    </span>
  );
}

export function LivingMapPage({ view }: { readonly view: LivingMapView }) {
  const { map, plans, error, refresh } = useLivingMap();
  const needsCount = map?.needs.length ?? 0;

  return (
    <div data-lm="root" data-living-map>
      <header data-lm="top">
        <div data-lm="brand">
          <BrandMark lit={needsCount > 0} />
          <span>REVIEW WORKSPACE</span>
        </div>
        <nav data-lm="views" aria-label="Views">
          <Link
            to="/living-map"
            search={{ view: "terminal" }}
            aria-current={view === "terminal" ? "page" : undefined}
          >
            TERMINAL
          </Link>
          <Link
            to="/living-map"
            search={{ view: "deck" }}
            aria-current={view === "deck" ? "page" : undefined}
          >
            DECK
            {needsCount > 0 ? <span data-lm="count">{needsCount}</span> : null}
          </Link>
        </nav>
        <div data-lm="top-status">
          <span data-lm={needsCount > 0 ? "led led-needs" : "led"} aria-hidden="true" />
          <span>
            {needsCount === 0
              ? "Nothing needs you"
              : needsCount === 1
                ? "1 thing needs you"
                : `${needsCount} things need you`}
          </span>
          <span data-lm="dim">·</span>
          <span>{map?.liveCount ?? 0} working</span>
        </div>
        <Link to="/workspace" data-lm="ghost-link">
          Classic review
        </Link>
        <Clock />
      </header>
      {error ? (
        <div data-lm="error" role="alert">
          Can’t reach the workspace server: {error}
        </div>
      ) : null}
      {map === null ? (
        <div data-lm="loading" aria-busy="true">
          {error ? "" : "Loading your projects…"}
        </div>
      ) : view === "deck" ? (
        <DeckView map={map} plans={plans} refresh={refresh} />
      ) : (
        <TerminalView map={map} />
      )}
    </div>
  );
}
