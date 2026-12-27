/** A printed pass for empty membership lists and the studio payout panel. */
export function MemberPass({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 360 248" className={className} aria-hidden="true" fill="none">
      <g transform="rotate(12 184 124)">
        <rect x="58" y="46" width="256" height="155" rx="12" fill="#ffb79d" />
        <rect x="66" y="54" width="240" height="139" rx="8" stroke="#c95433" strokeWidth="1.5" />
        {Array.from({ length: 7 }, (_, i) => (
          <circle key={i} cx={85 + i * 33} cy="71" r="5" fill="#f46c48" />
        ))}
      </g>
      <g transform="rotate(-9 174 135)">
        <path
          fill="var(--accent)"
          d="M44 59h262a10 10 0 0 1 10 10v54a12 12 0 1 0 0 24v54a10 10 0 0 1-10 10H44a10 10 0 0 1-10-10v-54a12 12 0 0 0 0-24V69a10 10 0 0 1 10-10Z"
        />
        <path d="M253 59v152" stroke="#efe8ff" strokeWidth="1.5" strokeDasharray="5 5" />
        <text x="53" y="99" fill="#fff9ee" fontFamily="var(--font-display)" fontWeight="600" letterSpacing="-1.3" fontSize="30">Orbit</text>
        <text x="55" y="185" fill="#fff9ee" fontWeight="650" fontSize="11" letterSpacing="2.4">MEMBER</text>
        <g stroke="#dacefc" strokeWidth="1.3">
          {Array.from({ length: 8 }, (_, i) => (
            <ellipse key={i} transform={`rotate(${i * 22.5} 183 137)`} cx="183" cy="137" rx="53" ry="24" />
          ))}
        </g>
        <path d="M183 110q3 24 25 27-22 3-25 27-3-24-25-27 22-3 25-27Z" fill="#fff9ee" />
        <g fill="#fff9ee">
          {[1, 4, 1, 2, 4, 2, 1, 2, 5, 2, 3, 2, 1, 4, 2, 3, 1, 4].map((height, i) => (
            <rect key={i} x="270" y={82 + 6 * i} width="22" height={height} />
          ))}
        </g>
      </g>
      <path d="M42 19q3 23 21 26-18 3-21 26-3-23-21-26 18-3 21-26Zm276 167q2 17 16 19-14 2-16 19-2-17-16-19 14-2 16-19Z" fill="var(--coral)" />
    </svg>
  );
}
