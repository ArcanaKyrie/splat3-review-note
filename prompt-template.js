window.SPLAT_PROMPT_TEMPLATE = {
  build({ matchCount, themeTitle, top3 }) {
    const lines = [
      `スプラ3振り返りノート相談（試合数: ${matchCount} / テーマ: ${themeTitle}）`,
      '断定や説教は避け、仮説を最大3つ・次に試すこと1つ・意図を聞く質問1つを返してください。',
      '【気になるシーン3つ】'
    ];
    if (!top3.length) {
      lines.push('該当なし');
    } else {
      top3.forEach((s, i) => {
        lines.push(`${i + 1}. ${s.dateLabel} ${s.rule} ${s.stage}（残り${s.remain}）：${s.reason}`);
      });
    }
    return lines.join('\n');
  }
};