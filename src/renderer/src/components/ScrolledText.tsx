// A text someone reads whole before deciding on it: on the card of a proposal (PostgresToolApprovals.tsx), or in a file of
// agents (AgentTransfer.tsx). A long one scrolls in its own box: then the keyboard reaches the box. As it comes, its edges
// are shaded where there is more; `as` and `className` make it another box, with a look of its own.
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

export function ScrolledText({
  as: Box = "p",
  className = "approval__why approval__notes",
  label,
  text,
}: {
  as?: "p" | "pre";
  className?: string;
  label: string;
  text: string;
}): ReactNode {
  const box = useRef<HTMLParagraphElement & HTMLPreElement>(null);
  const [scrolls, setScrolls] = useState(false);
  useEffect(() => {
    const el = box.current;
    // It is told once on observing, or as a closed fold around it opens, and again when the box gets taller or shorter.
    const sizes =
      el === null || typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(() => {
            setScrolls(el.scrollHeight > el.clientHeight);
          });
    if (el !== null) {
      sizes?.observe(el);
    }
    return () => {
      sizes?.disconnect();
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- other words in a box as tall are to be measured too
  }, [text]);
  return (
    <Box
      aria-label={label}
      className={className}
      ref={box}
      role="region"
      // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- only the keyboard's arrows scroll it without a mouse
      tabIndex={scrolls ? 0 : undefined}
    >
      {text}
    </Box>
  );
}
