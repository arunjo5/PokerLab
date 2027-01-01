import React from 'react';
import { Backdrop } from './Backdrop.jsx';
import { FeatureList, proFeatures } from './PlansView.jsx';
import { PickerDialog } from './Pickers.jsx';

// shown once per session when a free account fills its hand history
export function UpgradePrompt({ open, cap, limits, busy, onClose, onCompare, onUpgrade }) {
  if (!open) return null;
  return (
    <Backdrop onClose={onClose}>
      <PickerDialog className="share-modal upgrade-modal" label="Your hand history is full" onClose={onClose}>
        <div className="share-head">
          <div>
            <div className="auth-title">Your hand history is full</div>
            <div className="auth-sub">Free accounts keep up to {cap} hands. A new calculator hand can replace an older one. Replays and favorites stay.</div>
          </div>
          <button className="modal-x" onClick={onClose} aria-label="Close">×</button>
        </div>
        <div className="share-body">
          <FeatureList items={proFeatures(limits).slice(1)} />
          <div className="upgrade-price">Pro is $36 a year ($3 a month). Cancel anytime.</div>
          <div className="upgrade-foot">
            <button className="link-btn" onClick={onCompare}>Compare plans</button>
            <button className="btn btn-ghost" onClick={onClose}>Not now</button>
            <button className="btn btn-primary" onClick={onUpgrade} disabled={busy}>Upgrade to Pro</button>
          </div>
        </div>
      </PickerDialog>
    </Backdrop>
  );
}
