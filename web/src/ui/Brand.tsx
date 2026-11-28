/** Lifeline brand mark: a pulse line in a gradient tile. */
export function Mark() {
  return (
    <span className="mark" aria-hidden>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
        <path d="M2 12h4l2.5-6 4 12 2.5-6H22" />
      </svg>
    </span>
  );
}

export function Brand({ children = "Lifeline" }: { children?: React.ReactNode }) {
  return <span className="brand"><Mark />{children}</span>;
}
