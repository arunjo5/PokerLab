import React from 'react';

// Keeps the rest of the app when a page fails to render or its file can't be
// fetched, for example in a tab opened before the latest release.
export class ErrorBoundary extends React.Component {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidUpdate(prev) {
    if (this.state.failed && prev.page !== this.props.page) this.setState({ failed: false });
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return <>
      {this.props.header}
      <div className="demo-loader" role="alert">
        <p>{this.props.text}</p>
        <button className="btn" onClick={() => window.location.reload()}>Reload</button>
      </div>
    </>;
  }
}
