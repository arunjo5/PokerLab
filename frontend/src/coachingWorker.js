import { analyzeCoaching } from './coachingInsights.js';

self.onmessage = ({ data }) => {
  try {
    const { rows, options } = data;
    self.postMessage({ analysis: analyzeCoaching(rows, options) });
  } catch {
    self.postMessage({ error: 'Could not analyze these hands.' });
  }
};
