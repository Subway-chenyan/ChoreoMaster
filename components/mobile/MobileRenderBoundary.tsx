import React from 'react';

export class MobileRenderBoundary extends React.Component<{ children: React.ReactNode; onExit: () => void }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? (
      <div className="mobile-empty">
        <p>当前设备无法加载此视图，请检查图形支持或素材。</p>
        <button className="mobile-secondary" onClick={this.props.onExit}>
          返回编辑
        </button>
      </div>
    ) : (
      this.props.children
    );
  }
}
