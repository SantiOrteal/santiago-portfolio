import { useEffect, useEffectEvent, useRef, useState } from "react";
import { X } from "lucide-react";
import { getContent, profile } from "../../data/content";
import { useLanguage } from "../../context/LanguageContext";
import { useScrollSpy } from "../../hooks/useScroll";
import { BIT_EVENT, BIT_SECTIONS, BIT_STATE_EVENT, MINIMIZED_KEY, scriptLine, storage } from "../../lib/bit";
import { openTerminal } from "../../lib/terminal";
import BitFace from "./BitFace";

const ENTER_DELAY_MS = 2500;
const GREET_DELAY_MS = 900;
const SLEEP_AFTER_MS = 30000;
const QUIET_GAP_MS = 5000; // minimum time between unprompted comments
const GREETED_KEY = "bit-greeted";
const KONAMI = ["ArrowUp", "ArrowUp", "ArrowDown", "ArrowDown", "ArrowLeft", "ArrowRight", "ArrowLeft", "ArrowRight", "b", "a"];

// How long a reaction shows on Bit's face before going back to idle.
const MOOD_MS = { talking: 1800, happy: 2400, sad: 3500, dance: 3200, listening: 4000 };

const media = (q) => window.matchMedia(q).matches;
const scrollToSection = (id) => document.getElementById(id)?.scrollIntoView();

function Bubble({ message, t, closeLabel, onClose, onAction }) {
  return (
    <div
      key={message.id}
      className="bit-pop pointer-events-auto absolute bottom-full right-0 mb-3 w-[min(19rem,calc(100vw-2rem))] rounded-xl border border-border bg-surface-2/95 p-4 pr-9 text-[13.5px] leading-relaxed text-ink shadow-[0_20px_60px_-15px_rgba(0,0,0,0.7)] backdrop-blur-md"
    >
      <button
        type="button"
        onClick={onClose}
        aria-label={closeLabel}
        className="absolute right-2 top-2 flex h-6 w-6 items-center justify-center rounded-md text-ink-dim transition-colors hover:bg-surface hover:text-ink"
      >
        <X size={13} strokeWidth={1.75} />
      </button>
      <p>{t(message.key, message.vars)}</p>
      {message.actions?.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-2">
          {message.actions.map((item, i) => (
            <button
              key={item.action}
              type="button"
              onClick={() => onAction(item.action)}
              className={`rounded-full px-3 py-1 font-mono text-[11.5px] transition-colors duration-300 ${
                i === 0
                  ? "bg-blue text-bg hover:bg-blue-soft"
                  : "border border-border text-ink-muted hover:border-blue hover:text-ink"
              }`}
            >
              {t(item.label)}
            </button>
          ))}
        </div>
      )}
      {/* tail pointing at Bit */}
      <span className="absolute -bottom-[7px] right-9 h-3 w-3 rotate-45 border-b border-r border-border bg-surface-2" />
    </div>
  );
}

function Menu({ items, label, onSelect, onClose }) {
  const ref = useRef(null);

  useEffect(() => {
    ref.current?.querySelector("button")?.focus();
  }, []);

  const onKeyDown = (e) => {
    const buttons = [...ref.current.querySelectorAll("button")];
    const i = buttons.indexOf(document.activeElement);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : -1;
      buttons[(i + step + buttons.length) % buttons.length]?.focus();
    } else if (e.key === "Escape") {
      e.preventDefault();
      onClose(true);
    }
  };

  return (
    <div
      ref={ref}
      role="menu"
      aria-label={label}
      onKeyDown={onKeyDown}
      className="bit-pop pointer-events-auto absolute bottom-full right-0 mb-3 w-60 overflow-hidden rounded-xl border border-border bg-surface-2/95 p-1.5 shadow-[0_20px_60px_-15px_rgba(0,0,0,0.7)] backdrop-blur-md"
    >
      {items.map((item) => (
        <button
          key={item.action}
          type="button"
          role="menuitem"
          onClick={() => onSelect(item.action)}
          className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left font-mono text-[12.5px] text-ink-muted outline-none transition-colors hover:bg-surface hover:text-ink focus-visible:bg-surface focus-visible:text-ink"
        >
          <span className="text-blue-soft" aria-hidden="true">
            ›
          </span>
          {item.label}
        </button>
      ))}
    </div>
  );
}

/**
 * Bit, the site's scripted mascot. No AI: everything it says lives in
 * content.js. It comments on each section once, runs a guided tour, reacts
 * to events sent with `emitBit()` and falls asleep when left alone.
 *
 * Bubble and menu buttons carry an action name instead of a callback, so
 * every behavior goes through `runAction`.
 */
export default function Bit() {
  const { language } = useLanguage();
  const script = getContent(language).bit;

  const [visible, setVisible] = useState(false);
  const [minimized, setMinimized] = useState(() => storage.get("localStorage", MINIMIZED_KEY) === "1");
  const [mood, setMood] = useState("idle");
  const [message, setMessage] = useState(null);
  const [menuOpen, setMenuOpen] = useState(false);
  // Phones get Bit as a quiet button: no unprompted bubbles over the content.
  const [chatty] = useState(() => media("(min-width: 768px)"));

  const rootRef = useRef(null);
  const buttonRef = useRef(null);
  const timers = useRef({});
  const tour = useRef(null); // index of the current tour stop, or null
  const seen = useRef(new Set());
  const lastSaid = useRef(0);
  const factIndex = useRef(0);

  const later = (name, fn, ms) => {
    clearTimeout(timers.current[name]);
    timers.current[name] = setTimeout(fn, ms);
  };

  const isBusy = () => menuOpen || tour.current !== null;

  const react = (nextMood) => {
    setMood(nextMood);
    if (MOOD_MS[nextMood]) later("mood", () => setMood("idle"), MOOD_MS[nextMood]);
  };

  /** Resolves a script key in the current language. */
  const t = (key, vars) => scriptLine(script, key, vars);

  /**
   * Shows a bubble. Takes a script key, not text, so the bubble follows
   * language changes. Bubbles with buttons stay longer so people can answer.
   */
  const say = (key, { mood: nextMood = "talking", actions, ms, vars } = {}) => {
    const text = t(key, vars);
    lastSaid.current = Date.now();
    setMenuOpen(false); // whatever Bit says takes over the menu
    setMessage({ id: lastSaid.current, key, vars, actions });
    react(nextMood);
    const duration = ms ?? (actions ? 15000 : Math.min(9000, 3500 + text.length * 45));
    later("message", () => setMessage(null), duration);
  };

  const dismiss = () => {
    tour.current = null;
    clearTimeout(timers.current.message);
    setMessage(null);
  };

  const tourStep = (i) => {
    if (i >= BIT_SECTIONS.length) {
      tour.current = null;
      say("tourDone", { mood: "happy", ms: 9000 });
      return;
    }
    const id = BIT_SECTIONS[i];
    tour.current = i;
    seen.current.add(id);
    scrollToSection(id);
    const isLast = i === BIT_SECTIONS.length - 1;
    say(["tour", id], {
      ms: 30000,
      actions: [
        { label: isLast ? "finish" : "next", action: "tour-next" },
        { label: "exitTour", action: "dismiss" },
      ],
    });
  };

  const copyEmail = async () => {
    try {
      await navigator.clipboard.writeText(profile.email);
      say("say.copied", { mood: "happy" });
    } catch {
      say("say.copyFailed", { mood: "sad", vars: { email: profile.email } });
    }
  };

  const runAction = (action) => {
    switch (action) {
      case "tour-start":
        return tourStep(0);
      case "tour-next":
        return tourStep((tour.current ?? -1) + 1);
      case "tour-no":
        return say("tourNoReply");
      case "dismiss":
        return dismiss();
      case "projects":
        scrollToSection("projects");
        return say("say.projects", { mood: "happy" });
      case "contact":
        tour.current = null;
        scrollToSection("contact");
        return say("say.contact", { mood: "happy" });
      case "copy":
        return copyEmail();
      case "terminal":
        dismiss();
        return openTerminal();
      case "fact":
        say(["facts", factIndex.current % script.facts.length], { ms: 9000 });
        factIndex.current += 1;
        return;
      case "minimize":
        dismiss();
        setMinimized(true);
        return storage.set("localStorage", MINIMIZED_KEY, "1");
      case "dance":
        setMinimized(false);
        return say("say.dance", { mood: "dance", ms: 3200 });
      default:
    }
  };

  // --- menu ---------------------------------------------------------------
  const closeMenu = (restoreFocus) => {
    setMenuOpen(false);
    if (restoreFocus) buttonRef.current?.focus();
  };

  const toggleMenu = () => {
    if (menuOpen) return closeMenu(false);
    tour.current = null;
    clearTimeout(timers.current.message);
    setMessage(null);
    if (mood === "sleeping") setMood("idle");
    setMenuOpen(true);
  };

  // --- entrance and greeting --------------------------------------------
  const greet = useEffectEvent(() => {
    if (!chatty || minimized || storage.get("sessionStorage", GREETED_KEY)) return;
    storage.set("sessionStorage", GREETED_KEY, "1");
    say("greeting", {
      mood: "happy",
      actions: [
        { label: "tourYes", action: "tour-start" },
        { label: "tourNo", action: "tour-no" },
      ],
    });
  });

  useEffect(() => {
    const all = timers.current;
    const enter = setTimeout(() => setVisible(true), ENTER_DELAY_MS);
    const hello = setTimeout(greet, ENTER_DELAY_MS + GREET_DELAY_MS);
    return () => {
      clearTimeout(enter);
      clearTimeout(hello);
      Object.values(all).forEach(clearTimeout);
    };
  }, []);

  // --- one comment per section, the first time it is reached ------------
  const active = useScrollSpy(BIT_SECTIONS);

  const commentOn = useEffectEvent((id) => {
    if (!visible || minimized || !chatty || isBusy() || seen.current.has(id)) return;
    if (Date.now() - lastSaid.current < QUIET_GAP_MS) return;
    seen.current.add(id);
    say(["sections", id]);
  });

  useEffect(() => {
    if (!active) return;
    const timer = setTimeout(() => commentOn(active), 700);
    return () => clearTimeout(timer);
  }, [active]);

  // --- events from the rest of the page (emitBit) and the Konami code ----
  const onBitEvent = useEffectEvent(({ type, title, tech }) => {
    if (type === "dance") return runAction("dance");
    if (type === "open-menu") {
      setMinimized(false);
      storage.set("localStorage", MINIMIZED_KEY, "0");
      if (!menuOpen) toggleMenu();
      return;
    }
    if (minimized) return;

    // On phones Bit only changes its face; no bubbles over the content.
    const comment = (key, opts = {}) => (chatty ? say(key, opts) : react(opts.mood ?? "talking"));

    switch (type) {
      case "copied":
        return react("happy");
      case "listening":
        if (mood === "idle" || mood === "listening") react("listening");
        return;
      case "sending":
        clearTimeout(timers.current.mood);
        return setMood("thinking");
      case "sent":
        return comment("say.sent", { mood: "happy" });
      case "mailto":
        return comment("say.mailto", { mood: "happy" });
      case "error":
        return comment("say.sendError", {
          mood: "sad",
          actions: [{ label: "copyAction", action: "copy" }],
        });
      case "run":
        return comment("say.run", { mood: "happy" });
      case "unavailable":
        return comment("say.unavailable", { mood: "sad", ms: 4500 });
      case "pinged":
        return comment("say.pinged", { mood: "happy" });
      case "tech":
        if (!isBusy()) comment("say.tech", { vars: { tech } });
        return;
      case "project": {
        if (!title || isBusy()) return;
        const pick = Math.floor(Math.random() * script.project.length);
        return comment(["project", pick], {
          mood: "happy",
          vars: { title },
          actions: [{ label: "menu.contact", action: "contact" }],
        });
      }
      default:
    }
  });

  useEffect(() => {
    const onEvent = (e) => onBitEvent(e.detail);
    let pos = 0;
    const onKey = (e) => {
      if (e.target.closest?.("input, textarea, [contenteditable]")) return;
      pos = e.key === KONAMI[pos] ? pos + 1 : e.key === KONAMI[0] ? 1 : 0;
      if (pos === KONAMI.length) {
        pos = 0;
        onBitEvent({ type: "dance" });
      }
    };
    window.addEventListener(BIT_EVENT, onEvent);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener(BIT_EVENT, onEvent);
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  // Let the nav know whether Bit is hidden.
  useEffect(() => {
    window.dispatchEvent(new CustomEvent(BIT_STATE_EVENT, { detail: { minimized } }));
  }, [minimized]);

  // --- falls asleep when nobody moves, wakes up on any activity ----------
  const nap = useEffectEvent(() => {
    later("sleep", () => {
      if (isBusy()) return; // the next bit of activity schedules another nap
      setMessage(null);
      setMood("sleeping");
    }, SLEEP_AFTER_MS);
  });

  const wake = useEffectEvent(() => {
    if (mood === "sleeping") {
      setMood("idle");
      if (chatty && !minimized) say("say.wake", { mood: "happy" });
    }
    nap();
  });

  useEffect(() => {
    let last = 0;
    const onActivity = () => {
      const now = Date.now();
      if (now - last < 250) return; // pointermove fires a lot
      last = now;
      wake();
    };
    const events = ["pointermove", "pointerdown", "keydown", "scroll"];
    events.forEach((ev) => window.addEventListener(ev, onActivity, { passive: true }));
    nap();
    return () => events.forEach((ev) => window.removeEventListener(ev, onActivity));
  }, []);

  // --- eyes follow the cursor (a CSS transition does the smoothing) ------
  useEffect(() => {
    const node = rootRef.current;
    if (!node || !media("(pointer: fine)") || media("(prefers-reduced-motion: reduce)")) return;
    let frame = null;
    let point = null;
    const update = () => {
      frame = null;
      const rect = node.getBoundingClientRect();
      const dx = point.x - (rect.left + rect.width / 2);
      const dy = point.y - (rect.top + rect.height * 0.4);
      const len = Math.hypot(dx, dy) || 1;
      const reach = Math.min(1, len / 300);
      node.style.setProperty("--ex", `${((dx / len) * 3.5 * reach).toFixed(2)}px`);
      node.style.setProperty("--ey", `${((dy / len) * 2.5 * reach).toFixed(2)}px`);
    };
    const onMove = (e) => {
      point = { x: e.clientX, y: e.clientY };
      if (frame === null) frame = requestAnimationFrame(update);
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    return () => {
      window.removeEventListener("pointermove", onMove);
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [visible, minimized]);

  // Click outside closes the menu.
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e) => {
      if (!rootRef.current?.contains(e.target)) setMenuOpen(false);
    };
    window.addEventListener("pointerdown", onDown);
    return () => window.removeEventListener("pointerdown", onDown);
  }, [menuOpen]);

  const restore = () => {
    setMinimized(false);
    storage.set("localStorage", MINIMIZED_KEY, "0");
    say("say.back", { mood: "happy" });
  };

  const menuItems = ["tour-start", "projects", "contact", "copy", "terminal", "fact", "minimize"].map(
    (action) => ({ action, label: script.menu[action === "tour-start" ? "tour" : action] })
  );

  if (!visible) return null;

  return (
    <div
      ref={rootRef}
      className="pointer-events-none fixed bottom-4 right-4 z-40 flex flex-col items-end md:bottom-6 md:right-6"
    >
      {/* screen readers hear what Bit says without having to find the bubble */}
      <div aria-live="polite" className="sr-only">
        {message && t(message.key, message.vars)}
      </div>

      {minimized ? (
        <button
          type="button"
          onClick={restore}
          aria-label={script.restoreLabel}
          className="bit-pop pointer-events-auto flex items-center gap-2 rounded-full border border-border bg-surface-2/90 px-3.5 py-2 font-mono text-[12px] text-ink-muted shadow-xl backdrop-blur-md transition-colors hover:border-blue hover:text-ink"
        >
          <span className="status-dot h-1.5 w-1.5 rounded-full bg-blue" />
          {script.name}
        </button>
      ) : (
        <div className="relative">
          {menuOpen ? (
            <Menu
              items={menuItems}
              label={script.menuLabel}
              onClose={closeMenu}
              onSelect={(action) => {
                closeMenu(false);
                runAction(action);
              }}
            />
          ) : (
            message && (
              <Bubble message={message} t={t} closeLabel={script.closeBubble} onClose={dismiss} onAction={runAction} />
            )
          )}

          <button
            ref={buttonRef}
            type="button"
            onClick={toggleMenu}
            aria-label={script.buttonLabel}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            // no card: Bit floats free; the drop shadow keeps it readable over text
            className="bit-enter bit-button pointer-events-auto block h-[66px] w-[56px] rounded-2xl outline-offset-4 drop-shadow-[0_8px_18px_rgba(0,0,0,0.65)] transition-[filter] duration-300 hover:drop-shadow-[0_0_14px_rgba(91,141,239,0.6)] md:h-[92px] md:w-[78px]"
          >
            <BitFace mood={mood} />
          </button>
        </div>
      )}
    </div>
  );
}
