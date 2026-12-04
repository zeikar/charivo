import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { broadcastKey } from "../lib/broadcast-key";

/** The broadcast view's switch: B turns it on and off, Escape turns it off. */
export function useBroadcastView() {
  const [broadcast, setBroadcast] = useState(false);
  const scrollRef = useRef(0);

  const toggle = useCallback(() => {
    scrollRef.current = window.scrollY;
    setBroadcast((on) => !on);
  }, []);
  const exit = useCallback(() => setBroadcast(false), []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const key = broadcastKey(event);
      if (key === "toggle") toggle();
      else if (key === "exit") exit();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toggle, exit]);

  // The operator page is inert under the picture and too short to scroll, so it
  // gives up the keyboard on the way in and its place comes back on the way out.
  useLayoutEffect(() => {
    if (!broadcast) return;
    const top = scrollRef.current;
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    return () => window.scrollTo(0, top);
  }, [broadcast]);

  return { broadcast, enter: toggle, exit };
}
