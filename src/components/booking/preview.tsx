"use client";
import {
  ArrowRight,
  CalendarDays,
  ChevronDown,
  Clock3,
  ConciergeBell,
  Info,
  MapPin,
  UsersRound,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { manilaDay, sampleTimes, timeLabel, times } from "@/lib/preview";

export function Preview() {
  const modal = useRef<HTMLDialogElement>(null);
  const [day, setDay] = useState("");
  const [now, setNow] = useState<Date | null>(null);
  const [party, setParty] = useState(2);
  const [time, setTime] = useState(1140);
  const [result, setResult] = useState<number[] | null>(null);
  useEffect(() => {
    const start = new Date();
    setNow(start);
    setDay(manilaDay(start, 1));
  }, []);
  function show(slots: number[] | null) {
    setResult(slots);
    modal.current?.showModal();
  }
  const guests = party + (party === 1 ? " guest" : " guests");
  const dateText = day
    ? new Date(`${day}T12:00:00+08:00`).toLocaleDateString("en-US", {
        weekday: "short",
        month: "short",
        day: "numeric",
        timeZone: "Asia/Manila",
      })
    : "Choose date";
  return (
    <main>
      <header>
        <div className="brand">
          <ConciergeBell size={32} strokeWidth={1.6} />
          Dine Reserve
        </div>
        <button type="button" className="details" onClick={() => show(null)}>
          <Info size={18} /> Dining info
        </button>
      </header>
      <section aria-label="Table search">
        <div className="location">
          <MapPin size={16} />
          Manila, Philippines
        </div>
        <h1>
          Good food.
          <br />
          <em>Better together.</em>
        </h1>
        <p className="intro">Choose a date, a time, and who’s joining you.</p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            show(sampleTimes(day, time, new Date()));
          }}
        >
          <label>
            <CalendarDays />
            <span>
              Date<strong>{dateText}</strong>
            </span>
            <ChevronDown />
            <input
              aria-label="Date"
              type="date"
              value={day}
              min={now ? manilaDay(now) : undefined}
              max={now ? manilaDay(now, 30) : undefined}
              required
              onClick={(e) => {
                try {
                  e.currentTarget.showPicker?.();
                } catch {
                  /* Native date picker fallback */
                }
              }}
              onChange={(e) => setDay(e.target.value)}
            />
          </label>
          <label>
            <Clock3 />
            <span>
              Time<strong>{timeLabel(time)}</strong>
            </span>
            <ChevronDown />
            <select
              aria-label="Time"
              value={time}
              onChange={(e) => setTime(Number(e.target.value))}
            >
              {times.map((t) => (
                <option key={t} value={t}>
                  {timeLabel(t)}
                </option>
              ))}
            </select>
          </label>
          <label>
            <UsersRound />
            <span>
              Party size<strong>{guests}</strong>
            </span>
            <ChevronDown />
            <select
              aria-label="Party size"
              value={party}
              onChange={(e) => setParty(Number(e.target.value))}
            >
              {[1, 2, 3, 4, 5, 6, 7, 8].map((size) => (
                <option key={size} value={size}>
                  {size} {size > 1 ? "guests" : "guest"}
                </option>
              ))}
            </select>
          </label>
          <Button type="submit">
            Find a table <ArrowRight size={20} />
          </Button>
        </form>
        <p className="notice">Preview only · Sample times in Manila time · No bookings are saved</p>
      </section>
      <dialog ref={modal} aria-labelledby="dialog-title">
        <button
          className="close"
          type="button"
          aria-label="Close"
          onClick={() => modal.current?.close()}
        >
          <X />
        </button>
        <h2 id="dialog-title">{result ? "Sample times" : "Dining info"}</h2>
        {result ? (
          <>
            <p>
              {dateText} · {guests}
            </p>
            {result.length ? (
              <ul>
                {result.map((t) => (
                  <li key={t}>{timeLabel(t)}</li>
                ))}
              </ul>
            ) : (
              <p>Try a later date. Please allow at least two hours before seating.</p>
            )}
            <p>
              This preview uses sample hours. No live tables were checked and no request was sent.
            </p>
          </>
        ) : (
          <>
            <p>Sample hours in Manila</p>
            <p>
              Lunch · 10 AM to 2 PM
              <br />
              Dinner · 5 PM to 10 PM
            </p>
            <p>
              Allow 90 minutes for your meal. Try a party of up to eight people, at least two hours
              ahead.
            </p>
            <p>Live bookings will need staff confirmation. This demo only shows sample times.</p>
          </>
        )}
        <Button type="button" onClick={() => modal.current?.close()}>
          Back to search
        </Button>
      </dialog>
    </main>
  );
}
