import { lazy, Suspense } from 'react';
import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';

it('waits for a page that takes more than a second to load', async () => {
  const Page = lazy(() => new Promise(done => setTimeout(done, 1500, { default: () => <p>Page</p> })));
  render(<Suspense fallback="Loading…"><Page/></Suspense>);
  expect(await screen.findByText('Page')).toBeVisible();
});
