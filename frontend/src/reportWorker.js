import { buildReportItems } from './reportData.js';

self.onmessage = ({ data }) => {
  try {
    const items = buildReportItems(data, (done, total) => self.postMessage({ done, total }));
    self.postMessage({ items });
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
