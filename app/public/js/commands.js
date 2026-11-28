// Voice-command detection. Only fires when the WHOLE answer is roughly the command
// (a short utterance), so "I don't know why the index is unique but ..." is not a command.
const PHRASES = {
  repeat: ['repeat', 'repeat that', 'repeat the question', 'say again', 'say that again', 'again', 'dobara', 'dubara', 'phir se', 'fir se', 'phirse', 'फिर से', 'दोबारा'],
  slower: ['slower', 'slow', 'slow down', 'speak slower', 'dheere', 'dhire', 'dheere bolo', 'धीरे', 'धीरे बोलो'],
  skip: ['skip', 'skip it', 'skip this', 'next', 'next question', 'chhodo', 'chodo', 'chhod do', 'chhodiye', 'छोड़ो', 'छोड़ दो'],
  idk: ['i dont know', 'dont know', 'i do not know', 'no idea', 'i have no idea', 'not sure', 'pata nahi', 'pata nahin', 'pata nhi', 'nahi pata', 'nahin pata',
    'malum nahi', 'maloom nahi', 'मालूम नहीं', 'पता नहीं', 'नहीं पता', 'தெரியாது', 'theriyathu', 'தெரியல', 'അറിയില്ല', 'ariyilla', 'ariyilla'],
};

export function normalize(s) {
  return (s || '').toLowerCase().replace(/['’`]/g, '').replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
}

/** Returns 'repeat' | 'slower' | 'skip' | 'idk' | null */
export function detectCommand(transcript) {
  const t = normalize(transcript);
  if (!t) return null;
  const words = t.split(' ').length;
  // longest phrases first so "slow down" beats "slow"
  for (const [cmd, list] of Object.entries(PHRASES)) {
    for (const p of [...list].sort((a, b) => b.length - a.length)) {
      const np = normalize(p); const pw = np.split(' ').length;
      if ((t === np || (` ${t} `).includes(` ${np} `)) && words <= pw + 2) return cmd;
    }
  }
  return null;
}
