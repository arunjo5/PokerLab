import { fireEvent, within } from '@testing-library/react';

export function chooseOption(control, value) {
  fireEvent.click(control);
  const list = document.getElementById(control.getAttribute('aria-controls'));
  const options = within(list).getAllByRole('option');
  const option = options.find(el => el.dataset.value === String(value));
  if (!option) throw new Error('Missing option ' + value + ' in ' + list.textContent);
  fireEvent.click(option);
}
