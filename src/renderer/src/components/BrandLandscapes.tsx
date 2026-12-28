// Both drawings keep the space above the horizon clear for the workspace name.
function Stars() {
  return (
    <g className="landscape__night" fill="var(--art-logo)">
      <circle cx="15" cy="63" r="1" />
      <circle cx="48" cy="53" r="1" />
      <circle cx="289" cy="54" r="1.2" />
      <circle cx="198" cy="52" r="0.9" />
      <circle cx="128" cy="58" r="0.8" />
      <circle cx="308" cy="54" r="0.9" />
      <circle cx="80" cy="71" r="0.9" />
      <circle cx="147" cy="50" r="0.9" />
      <circle cx="253" cy="76" r="0.9" />
      <circle cx="30" cy="81" r="0.7" />
      <circle cx="178" cy="75" r="1.1" />
      <circle cx="237" cy="56" r="0.85" />
    </g>
  );
}

function Fighter() {
  return (
    <g fill="var(--art-logo)">
      <path d="M-42-6L-53-16L-43-16L-26-10L-23-10L-28-29L-21-29L10-11L18-7L35-5L58 0L35 5L18 7L10 11L-21 29L-28 29L-23 10L-26 10L-43 16L-53 16L-42 6Z" />
      <path d="M-45-6H-33V6H-45ZM-47-5H-42V-1H-47ZM-47 1H-42V5H-47Z" />
      <path
        fill="var(--art-sky)"
        d="M12 0Q24-8 36 0Q24 8 12 0ZM-45-1H-25L-8 0L-25 1H-45Z"
      />
      <path fill="var(--art-logo)" d="M14 0Q19-4 25 0Q19 4 14 0Z" />
      <path
        fill="var(--art-sky)"
        opacity=".6"
        d="M-45-12L-20-5L6-7L-22-7ZM-45 12L-20 5L6 7L-22 7Z"
      />
      <path
        fill="var(--art-sky)"
        opacity=".3"
        d="M-25 27L-6 12L-21 12ZM-25-27L-6-12L-21-12Z"
      />
    </g>
  );
}

export function Formation() {
  return (
    <>
      <rect x="-320" width="960" height="150" fill="var(--art-sky)" />
      <Stars />
      <circle
        className="landscape__day"
        cx="275"
        cy="72"
        r="19"
        fill="var(--notice)"
      />
      <path
        className="landscape__night"
        transform="translate(275 72)"
        d="M2-16A16 16 0 1 0 16 7Q-3 11 2-16"
        fill="var(--art-logo)"
      />
      <path
        d="M-320 82L-88 65L0 97L31 89L67 101L91 94L137 110L177 101L191 104L240 87L252 91L292 73L320 82L392 70L434 88H640V150H-320Z"
        fill="var(--art-haze)"
      />
      <path
        d="M-320 87L-90 91L-53 81L0 99L40 115L72 121L110 131L146 127L180 117L221 103L241 104L282 86L320 98L380 79L439 88H640V150H-320Z"
        fill="var(--art-ridge)"
      />
      <path
        d="M-320 105L-74 95L-28 99L0 108L51 120L62 118L114 137L165 128L207 117L246 111L269 106L291 109L320 93L360 109L419 97H640V150H-320Z"
        fill="var(--bar)"
      />
      <g fill="none" stroke="var(--accent)">
        <path
          d="M-320 175L-4 92Q30 83 74 71M-320 182L-4 96Q36 85 75 73"
          strokeWidth="1.2"
        />
        <path
          d="M-320 172L-2 118Q104 100 156 84M-320 177L-2 123Q104 105 157 88"
          strokeWidth="1.7"
        />
        <path d="M-320 228L93 116M-320 234L94 118" strokeWidth="1" />
      </g>
      <g transform="translate(96 65) rotate(-17) scale(.52 .41)">
        <Fighter />
      </g>
      <g transform="translate(117 111) rotate(-16) scale(.54 .42)">
        <Fighter />
      </g>
      <g transform="translate(197 74) rotate(-16) scale(.98 .76)">
        <Fighter />
      </g>
    </>
  );
}

function Palm() {
  return (
    <>
      <path d="M-2 0Q-6 30-19 57H-12Q-1 31 1 0Z" />
      <path d="M0 1Q-14-9-30 5Q-28-1-21-4L-23-5Q-10-10 0 1M0 1Q-9 2-19 20Q-18 9-15 8L-15 6Q-10-1 0 1M-1 1Q12 3 18 19Q21 11 14 6L16 6Q8-1-1 1M0 1Q10-6 30 3Q27-4 19-5L22-6Q9-9 0 1M0 1Q3-12 18-15Q9-17 6-14L6-16Q-2-11 0 1M0 1Q-5-13-20-15Q-15-17-10-15L-11-17Q-1-14 0 1M-1 0Q-6-15 2-22Q3-11-1 0" />
    </>
  );
}

export function Boipeba({ id }: { id: string }) {
  return (
    <>
      <defs>
        <linearGradient id={`horizon-${id}`} x2="0" y2="1">
          <stop stopColor="var(--art-sky)" />
          <stop offset=".29" stopColor="var(--art-sky)" />
          <stop offset=".63" stopColor="var(--art-glow)" />
        </linearGradient>
        <linearGradient id={`water-${id}`} x2="0" y2="1">
          <stop stopColor="var(--art-sea)" />
          <stop offset=".88" stopColor="var(--art-deep)" />
        </linearGradient>
      </defs>
      <rect x="-320" width="960" height="150" fill={`url(#horizon-${id})`} />
      <Stars />
      <circle cx="212" cy="85" r="30" fill="var(--art-sun)" opacity=".2" />
      <circle cx="212" cy="85" r="23" fill="var(--art-sun)" />
      <path d="M-320 91H640V150H-320Z" fill={`url(#water-${id})`} />
      <path
        d="M191 94h42m-37 4h27m-10 4h16m-27-1h5m-13 5h23"
        stroke="var(--art-glint)"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
      <path
        d="M0 97Q27 102 52 99T100 101T155 101M245 99Q267 99 279 96T326 98M158 111Q180 109 201 112T240 111"
        fill="none"
        stroke="var(--art-foam)"
        opacity=".7"
        strokeWidth="1.4"
      />
      <path
        fill="var(--art-sand)"
        d="M-320 88H78Q100 92 149 95Q88 102 62 103Q26 106 86 113Q118 116 138 128H-320Z"
      />
      <path
        d="M-320 82H-50Q-20 78 0 85Q18 78 38 83Q55 73 74 85Q89 81 103 88Q119 86 137 94L0 92H-320Z"
        fill="var(--art-leaf)"
      />
      <g fill="var(--art-leaf)">
        <g transform="translate(77 68) scale(.48)">
          <Palm />
        </g>
        <g transform="translate(99 76) scale(.3)">
          <Palm />
        </g>
        <g transform="translate(59 68) scale(-.44 .44)">
          <Palm />
        </g>
        <g transform="translate(114 81) scale(-.24 .24)">
          <Palm />
        </g>
      </g>
      <path
        d="M140 96Q40 105 70 106Q116 110 135 120Q116 115 80 113C15 106 64 102 140 96Z"
        fill="var(--art-foam)"
      />
      <path
        d="M254 113Q288 99 320 106T400 111H640V150H249Z"
        fill="var(--art-sand)"
      />
      <path
        d="M-320 99H-50Q-10 92 0 92Q26 93 38 108L67 115Q120 130 189 127T260 115Q301 99 320 109T400 114H640V151H-320Z"
        fill="var(--bar)"
      />
      <g fill="var(--art-ink)">
        <g transform="translate(36 69) scale(.9) rotate(6)">
          <Palm />
        </g>
        <g transform="translate(9 85) scale(.56 .56)">
          <Palm />
        </g>
        <g transform="translate(290 79) scale(-.7 .7)">
          <Palm />
        </g>
      </g>
      <path d="M144 108L181 106L174 112H151Z" fill="var(--art-ink)" />
      <path
        d="M151 106V99H172V106M160 107V99"
        fill="none"
        stroke="var(--art-ink)"
        strokeWidth="1.6"
      />
      <path d="M147 99L151 96H171L176 99Z" fill="var(--art-sun)" />
      <path
        d="M142 114H166M168 116H181M210 118H225M229 116H239"
        stroke="var(--art-foam)"
        strokeLinecap="round"
      />
      <path
        d="M126 72Q131 71 135 75Q137 69 143 68M143 60Q147 60 150 63Q152 59 156 58"
        fill="none"
        stroke="var(--art-ink)"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
      <path
        d="M-320 105H0Q28 109 53 116L140 136L256 128L287 119L320 111L405 117H640V151H-320Z"
        fill="var(--bar)"
      />
    </>
  );
}
