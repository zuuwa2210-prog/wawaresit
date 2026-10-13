import React from 'react';

const MOODS = ['neutral', 'happy', 'tired', 'stressed', 'confused'];
const ANIM = {
  neutral: 'wawa-float 4s ease-in-out infinite',
  happy: 'wawa-float 3.2s ease-in-out infinite',
  tired: 'wawa-breathe 5.5s ease-in-out infinite',
  stressed: 'wawa-worry 3.6s ease-in-out infinite',
  confused: 'wawa-think 3.4s ease-in-out infinite',
};

// Wawa's face follows real app state. `pulse` is a timestamp of the last real success;
// the cheer bounce only plays within 1.5 s of it.
export default function Wawa({ mood = 'neutral', size = 64, pulse = 0 }) {
  const cheer = pulse && mood === 'happy' && Date.now() - pulse < 1500;
  return (
    <div className="wawa" role="img" aria-label={'Wawa: ' + mood} style={{ width: size, height: size, flex: 'none', position: 'relative', animation: ANIM[mood] || ANIM.neutral }}>
      <div key={cheer ? 'c' + pulse : 'still'} className="wawa" style={{ position: 'absolute', inset: 0, animation: cheer ? 'wawa-cheer .9s ease-out' : 'none' }}>
        <div style={{ position: 'absolute', inset: 0, borderRadius: '50%', overflow: 'hidden', background: '#fff', boxShadow: '0 0 0 2px #F7C6D9' }}>
          {MOODS.map((m) => (
            <img key={m} src={`/wawa/${m}.jpg`} alt="" draggable={false}
              style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover', opacity: m === mood ? 1 : 0, transform: m === mood ? 'scale(1)' : 'scale(.96)', transition: 'opacity .45s ease, transform .45s ease' }} />
          ))}
        </div>
      </div>
    </div>
  );
}
