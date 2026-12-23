// The picture beside the sign-in form: a retro board in progress, with two people on it.
import React from 'react';
import { NOTE } from '@mirro/shared';

const NOTES = [
  [92, 176, NOTE.yellow, ['Pairing on', 'the refund bug']], [262, 176, NOTE.yellow, ['Demo landed', 'first time']],
  [92, 346, NOTE.yellow, ['Reviews are', 'faster now']],
  [502, 176, NOTE.pink, ['CI takes', '25 minutes']], [672, 176, NOTE.pink, ['Login test', 'is flaky']],
  [502, 346, NOTE.pink, ['Friday deploys', 'break things']], [672, 346, NOTE.pink, ['Who owns', 'this ticket?']],
  [262, 640, NOTE.green, ['Split the', 'CI pipeline']], [502, 640, NOTE.green, ['Freeze deploys', 'after Thursday']],
];

function Note({ x, y, fill, lines }) {
  return (
    <g>
      <rect x={x + 3} y={y + 6} width="150" height="150" rx="3" fill="#0b1c78" opacity=".28" />
      <rect x={x} y={y} width="150" height="150" rx="3" fill={fill} />
      {lines.map((l, i) => <text key={l} x={x + 75} y={y + 80 + (i - (lines.length - 1) / 2) * 24} textAnchor="middle" fontSize="18" fill="#15171c">{l}</text>)}
    </g>
  );
}

function Cursor({ x, y, color, name }) {
  return (
    <g transform={`translate(${x} ${y})`}>
      <path d="M0 0 5 25 11.5 17.5 21 16.5z" fill={color} stroke="#fff" strokeWidth="2" strokeLinejoin="round" />
      <rect x="18" y="23" width={name.length * 10 + 20} height="28" rx="7" fill={color} />
      <text x="28" y="42.5" fontSize="16" fontWeight="600" fill="#fff">{name}</text>
    </g>
  );
}

export default function LoginScene() {
  return (
    <div className="auth-scene" aria-hidden="true">
      <svg viewBox="0 0 900 900" preserveAspectRatio="xMidYMid slice">
        <defs>
          <pattern id="dots" width="30" height="30" patternUnits="userSpaceOnUse"><circle cx="2" cy="2" r="1.4" fill="#fff" opacity=".22" /></pattern>
          <marker id="tip" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0 10 5 0 10z" fill="#fff" /></marker>
        </defs>
        <rect x="-900" y="-900" width="2700" height="2700" fill="url(#dots)" />
        <g fill="#fff" fillOpacity=".12" stroke="#fff" strokeOpacity=".35">
          <rect x="62" y="110" width="380" height="420" rx="12" /><rect x="472" y="110" width="380" height="420" rx="12" />
          <rect x="232" y="574" width="450" height="246" rx="12" />
        </g>
        <g fill="#fff" fontSize="21" fontWeight="600">
          <text x="92" y="152">What went well</text><text x="502" y="152">What to improve</text><text x="262" y="616">Action items</text>
        </g>
        <g fill="none" stroke="#fff" strokeWidth="2.5" markerEnd="url(#tip)">
          <path d="M577 498C577 590 577 560 577 632" />
        </g>
        {NOTES.map(([x, y, fill, lines]) => <Note key={lines.join()} x={x} y={y} fill={fill} lines={lines} />)}
        <rect x="668" y="172" width="158" height="158" rx="5" fill="none" stroke="#a61e4d" strokeWidth="3" />
        <Cursor x={790} y={296} color="#a61e4d" name="Maya" />
        <Cursor x={372} y={748} color="#0b7285" name="Alex" />
      </svg>
    </div>
  );
}
