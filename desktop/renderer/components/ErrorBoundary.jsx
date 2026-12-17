// 화면 코드가 멈춰도 빈 화면 대신 까닭과 다시 불러오기 단추를 보인다
import { Component } from "react";

export default class ErrorBoundary extends Component {
  state = { error: null };

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    console.error("[wecut] 화면 오류", error, info);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="app-error">
        <h1>화면에 문제가 생겼어요</h1>
        <p>저장하지 않은 고친 내용은 사라질 수 있어요. 다시 불러와 주세요.</p>
        <p className="app-error-detail">{String(this.state.error?.message || this.state.error)}</p>
        <button type="button" className="button primary" onClick={() => window.location.reload()}>
          다시 불러오기
        </button>
      </div>
    );
  }
}
