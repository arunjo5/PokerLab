import { runChecks } from './sessionGrading.js';

self.onmessage = ({ data }) => {
  const { rows, start, count } = data;
  runChecks(rows, start, count, message => self.postMessage(message));
};
