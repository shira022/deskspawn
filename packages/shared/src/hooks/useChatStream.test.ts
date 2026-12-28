/**
 * summarizePipelineResult — 生成完了サマリの判定テスト。
 *
 * 検証フェーズの散文に "no errors found" / 「エラーはありません」のような
 * 否定文が含まれてもエラー扱いしないこと、stepLogs のツールエラーを
 * 検証失敗（警告）と区別して情報表示すること、および「検証の後に修正が
 * 入った」古い判定を最終状態として断定しないことを検証する。
 */

import { describe, it, expect } from "vitest";
import { summarizePipelineResult, getErrorHint } from "./useChatStream";
import i18n from "../lib/i18n";
import { providerLabels } from "../lib/constants";

function makeOutputs(over: Record<string, string> = {}) {
  const outputs: Record<string, { label: string; text: string }> = {
    planner: { label: "Planning", text: "Build a todo app" },
    coder: { label: "Code", text: "Created src/App.tsx and src/main.tsx" },
  };
  for (const [phase, text] of Object.entries(over)) {
    outputs[phase] = { label: phase, text };
  }
  return outputs;
}

describe("summarizePipelineResult (simple mode)", () => {
  it("A: visual_qa の ❌ FAIL は警告を出す（消さない）", () => {
    const text = summarizePipelineResult(
      makeOutputs({ visual_qa: "❌ FAIL: blank page" }),
      { simpleMode: true, language: "ja", stepErrorCount: 0 },
    );
    expect(text).toContain("一部の問題が検出されました");
    expect(text).toContain("エラーが検出されました");
    expect(text).not.toContain("正常に生成されました");
  });

  it("B: 検証失敗は無いが stepLogs にエラーがある場合は情報表示し、警告を出さない", () => {
    const text = summarizePipelineResult(
      makeOutputs({ verifier: "Verification passed", visual_qa: "✅ PASS" }),
      { simpleMode: true, language: "ja", stepErrorCount: 3 },
    );
    expect(text).toContain("3 件のツールエラー");
    expect(text).not.toContain("一部の問題が検出されました");
    expect(text).not.toContain("エラーが検出されました");
  });

  it("C: 検証失敗も stepLogs エラーも無ければ正常表示", () => {
    const text = summarizePipelineResult(
      makeOutputs({ verifier: "All good", visual_qa: "✅ PASS" }),
      { simpleMode: true, language: "ja", stepErrorCount: 0, flowVerdict: "current" },
    );
    expect(text).toContain("正常に生成されました");
    expect(text).not.toContain("エラーが検出されました");
  });

  it("D: 'no errors found' のような否定文はエラー扱いしない", () => {
    const text = summarizePipelineResult(
      makeOutputs({ verifier: "No errors found", visual_qa: "No errors found" }),
      { simpleMode: true, language: "ja", stepErrorCount: 0, flowVerdict: "current" },
    );
    expect(text).toContain("正常に生成されました");
    expect(text).not.toContain("エラーが検出されました");
    expect(text).not.toContain("一部の問題が検出されました");
  });

  it("D: 「エラーはありません」もエラー扱いしない", () => {
    const text = summarizePipelineResult(
      makeOutputs({ verifier: "検証完了: エラーはありません", visual_qa: "問題なし" }),
      { simpleMode: true, language: "ja", stepErrorCount: 0, flowVerdict: "current" },
    );
    expect(text).toContain("正常に生成されました");
    expect(text).not.toContain("エラーが検出されました");
  });

  it("否定されていないエラー散文は検証失敗として警告する", () => {
    const text = summarizePipelineResult(
      makeOutputs({ verifier: "3 errors found in src/App.tsx" }),
      { simpleMode: true, language: "ja", stepErrorCount: 0 },
    );
    expect(text).toContain("一部の問題が検出されました");
  });

  it("英語でも A/B/C が正しく切り替わる", () => {
    const a = summarizePipelineResult(
      makeOutputs({ visual_qa: "❌ FAIL" }),
      { simpleMode: true, language: "en", stepErrorCount: 0 },
    );
    expect(a).toContain("Some issues were detected");

    const b = summarizePipelineResult(
      makeOutputs({ verifier: "Verification passed", visual_qa: "✅ PASS" }),
      { simpleMode: true, language: "en", stepErrorCount: 2 },
    );
    expect(b).toContain("2 tool error");
    expect(b).not.toContain("Errors were detected");

    const c = summarizePipelineResult(makeOutputs(), { simpleMode: true, language: "en", stepErrorCount: 0, flowVerdict: "current" });
    expect(c).toContain("Generated successfully");
  });

  it("F1: エラー語を含まないフェーズ失敗でも phaseFailed=true なら警告する", () => {
    const outputs = makeOutputs({
      verifier: "⚠️ verifier フェーズで問題が発生しました: 応答がタイムアウトしました",
    });

    const warned = summarizePipelineResult(outputs, {
      simpleMode: true,
      language: "ja",
      stepErrorCount: 0,
      phaseFailed: true,
    });
    expect(warned).toContain("一部の問題が検出されました");
    expect(warned).toContain("エラーが検出されました");
    expect(warned).not.toContain("正常に生成されました");

    // 構造的シグナルが無ければ現行のテキスト判定のみ（エラー語なし → 正常）
    const normal = summarizePipelineResult(outputs, {
      simpleMode: true,
      language: "ja",
      stepErrorCount: 0,
      flowVerdict: "current",
      phaseFailed: false,
    });
    expect(normal).toContain("正常に生成されました");
    expect(normal).not.toContain("エラーが検出されました");
  });

  describe("F3: 近接した否定・解消のみを抑制に使う", () => {
    const suppressed = [
      "No errors found",
      "検証完了: エラーはありません",
      "errors were resolved",
      "エラーは修正済み",
    ];
    const warned = [
      "PASS: 3 errors remain",
      "3 errors found in src/App.tsx",
      "Verification passed, but 1 failure remains",
    ];

    for (const text of suppressed) {
      it(`抑制する: ${text}`, () => {
        const out = summarizePipelineResult(makeOutputs({ verifier: text }), {
          simpleMode: true, language: "ja", stepErrorCount: 0, flowVerdict: "current",
        });
        expect(out).toContain("正常に生成されました");
        expect(out).not.toContain("一部の問題が検出されました");
      });
    }

    for (const text of warned) {
      it(`抑制しない（警告）: ${text}`, () => {
        const out = summarizePipelineResult(makeOutputs({ verifier: text }), {
          simpleMode: true, language: "ja", stepErrorCount: 0,
        });
        expect(out).toContain("一部の問題が検出されました");
      });
    }
  });
});

describe("R2: get_errors() の語境界", () => {
  it("verifier の成功定型文「get_errors() returns empty」は警告しない", () => {
    const text = summarizePipelineResult(
      makeOutputs({ verifier: "✅ All errors resolved (get_errors() returns empty)." }),
      { simpleMode: true, language: "ja", stepErrorCount: 0, flowVerdict: "current" },
    );
    expect(text).toContain("正常に生成されました");
    expect(text).not.toContain("一部の問題が検出されました");
  });

  it("実エラー「3 errors found in src/App.tsx」は警告する", () => {
    const text = summarizePipelineResult(
      makeOutputs({ verifier: "3 errors found in src/App.tsx" }),
      { simpleMode: true, language: "ja", stepErrorCount: 0 },
    );
    expect(text).toContain("一部の問題が検出されました");
  });
});

describe("R3: critical は visual_qa のみ", () => {
  it("verifier の「No critical issues」は警告しない", () => {
    const text = summarizePipelineResult(
      makeOutputs({ verifier: "No critical issues found", visual_qa: "✅ PASS" }),
      { simpleMode: true, language: "ja", stepErrorCount: 0, flowVerdict: "current" },
    );
    expect(text).toContain("正常に生成されました");
    expect(text).not.toContain("一部の問題が検出されました");
  });

  it("visual_qa の critical は失敗扱い", () => {
    const text = summarizePipelineResult(
      makeOutputs({ verifier: "All good", visual_qa: "❌ Critical errors on page" }),
      { simpleMode: true, language: "ja", stepErrorCount: 0 },
    );
    expect(text).toContain("一部の問題が検出されました");
  });
});

describe("R4: 後置否定と否定窓の精度", () => {
  const suppressedAfter = ["Errors: 0", "errors: none", "エラー 0件"];
  for (const text of suppressedAfter) {
    it(`後置否定で抑制: ${text}`, () => {
      const out = summarizePipelineResult(makeOutputs({ verifier: text }), {
        simpleMode: true, language: "ja", stepErrorCount: 0, flowVerdict: "current",
      });
      expect(out).toContain("正常に生成されました");
      expect(out).not.toContain("一部の問題が検出されました");
    });
  }

  it("節をまたいだ否定では本物のエラーを抑制しない", () => {
    const out = summarizePipelineResult(
      makeOutputs({ verifier: "No files changed. 3 errors found" }),
      { simpleMode: true, language: "ja", stepErrorCount: 0 },
    );
    expect(out).toContain("一部の問題が検出されました");
  });
});

describe("R6: 直後アンカーの日本語否定（〜もなく / 〜なく）", () => {
  const suppressed = [
    "ビルドエラーもなく、正常に動作しています。",
    "エラーなく動作しています。",
    "エラーが無く、正常です。",
    "エラーはありません。",
  ];
  for (const text of suppressed) {
    it(`抑制する（偽陽性の再発防止）: ${text}`, () => {
      const out = summarizePipelineResult(makeOutputs({ verifier: text }), {
        simpleMode: true, language: "ja", stepErrorCount: 0, flowVerdict: "current",
      });
      expect(out).toContain("正常に生成されました");
      expect(out).not.toContain("一部の問題が検出されました");
    });
  }

  const warned = [
    "エラーが3件見つかりました。",
    "エラーが少なくとも3件あります。",
  ];
  for (const text of warned) {
    it(`抑制しない（過剰抑制の防止）: ${text}`, () => {
      const out = summarizePipelineResult(makeOutputs({ verifier: text }), {
        simpleMode: true, language: "ja", stepErrorCount: 0,
      });
      expect(out).toContain("一部の問題が検出されました");
    });
  }

  it("成功文＋step エラー2件は ⚠️ 警告ではなく ℹ️ の情報行になる", () => {
    const out = summarizePipelineResult(
      makeOutputs({
        verifier: "ToDoアプリを作成・確認しました。ビルドエラーもなく、正常に動作しています。",
        visual_qa: "✅ PASS",
      }),
      { simpleMode: true, language: "ja", stepErrorCount: 2 },
    );
    expect(out).toContain("2 件のツールエラー");
    expect(out).not.toContain("一部の問題が検出されました");
    expect(out).not.toContain("エラーが検出されました");
  });
});

describe("R5: technical mode (simpleMode=false)", () => {
  it("verifier にエラー語・visual_qa は PASS → ⚠️ 警告付きパス", () => {
    const out = summarizePipelineResult(
      makeOutputs({ verifier: "3 errors found in src/App.tsx", visual_qa: "✅ PASS" }),
      { simpleMode: false, language: "ja", stepErrorCount: 0 },
    );
    expect(out).toContain("⚠️ **警告付きパス**");
    expect(out).not.toContain("❌ **失敗**");
    expect(out).not.toContain("✅ **パス**");
  });

  it("visual_qa が ❌ のときは ❌ 失敗", () => {
    const out = summarizePipelineResult(
      makeOutputs({ verifier: "All good", visual_qa: "❌ FAIL: blank page" }),
      { simpleMode: false, language: "ja", stepErrorCount: 0 },
    );
    expect(out).toContain("❌ **失敗**");
    expect(out).not.toContain("⚠️ **警告付きパス**");
  });

  it("英語でも verifier エラー + visual  PASS は Passed with warnings", () => {
    const out = summarizePipelineResult(
      makeOutputs({ verifier: "3 errors found", visual_qa: "✅ PASS" }),
      { simpleMode: false, language: "en", stepErrorCount: 0 },
    );
    expect(out).toContain("⚠️ **Passed with warnings**");
    expect(out).not.toContain("❌ **Failed**");
  });
});

describe("R7: stepLogs エラーは自動修正を断定しない", () => {
  it("日本語: 「自動修正」と断定しない", () => {
    const out = summarizePipelineResult(
      makeOutputs({ verifier: "Verification passed", visual_qa: "✅ PASS" }),
      { simpleMode: true, language: "ja", stepErrorCount: 3 },
    );
    expect(out).toContain("ツールエラー");
    expect(out).not.toContain("自動修正");
  });

  it("英語: 'auto-corrected' と断定しない", () => {
    const out = summarizePipelineResult(
      makeOutputs({ verifier: "Verification passed", visual_qa: "✅ PASS" }),
      { simpleMode: true, language: "en", stepErrorCount: 3 },
    );
    expect(out).toContain("tool error");
    expect(out).not.toContain("auto-corrected");
  });
});

describe("R8: プレビューの位置を断定しない", () => {
  it("日本語: 最終行が「チャット下」等の位置断定を含まない", () => {
    const out = summarizePipelineResult(
      makeOutputs({ verifier: "All good", visual_qa: "✅ PASS" }),
      { simpleMode: true, language: "ja", stepErrorCount: 0 },
    );
    expect(out).toContain("アプリはプレビューパネルで確認できます。");
    expect(out).not.toContain("チャット下");
    expect(out).not.toContain("パネルで下");
  });

  it("英語: 最終行が 'below' 等の位置断定を含まない", () => {
    const out = summarizePipelineResult(
      makeOutputs({ verifier: "All good", visual_qa: "✅ PASS" }),
      { simpleMode: true, language: "en", stepErrorCount: 0 },
    );
    expect(out).toContain("You can preview the app in the preview panel.");
    expect(out).not.toContain("preview panel below");
  });
});

describe("R9: 検証後に修正が入った場合（qaVerdict='stale'）", () => {
  it("日本語: 断定せず、確認を促す（修正が必要とは言わない）", () => {
    const out = summarizePipelineResult(
      makeOutputs({ verifier: "3 errors found", visual_qa: "❌ FAIL: blank page" }),
      { simpleMode: true, language: "ja", stepErrorCount: 0, qaVerdict: "stale" },
    );
    expect(out).toContain("検証で問題が指摘され、修正を適用しました。最終状態はまだ確認されていません。");
    expect(out).toContain("プレビューで最終状態をご確認ください。");
    expect(out).not.toContain("修正が必要な場合があります");
    expect(out).not.toContain("一部の問題が検出されました");
  });

  it("英語: does not assert corrections are needed", () => {
    const out = summarizePipelineResult(
      makeOutputs({ verifier: "3 errors found", visual_qa: "❌ FAIL: blank page" }),
      { simpleMode: true, language: "en", stepErrorCount: 0, qaVerdict: "stale" },
    );
    expect(out).toContain("Issues were reported during verification and fixes were applied. The final state has not been verified yet.");
    expect(out).toContain("Please review the final state in the preview.");
    expect(out).not.toContain("You may need to make corrections");
    expect(out).not.toContain("Some issues were detected");
  });

  it("qaVerdict='current' なら従来どおり断定する（A）", () => {
    const out = summarizePipelineResult(
      makeOutputs({ verifier: "3 errors found", visual_qa: "❌ FAIL: blank page" }),
      { simpleMode: true, language: "ja", stepErrorCount: 0, qaVerdict: "current" },
    );
    expect(out).toContain("一部の問題が検出されました");
    expect(out).toContain("修正が必要な場合があります");
  });
});

describe("R10: タイムアウト中断の明示", () => {
  it("日本語: 短いフェーズ名で時間切れ行を出す（生 id を出さない）", () => {
    const out = summarizePipelineResult(
      makeOutputs({ verifier: "⚠️ verifier フェーズで問題が発生しました: 応答がタイムアウトしました" }),
      {
        simpleMode: true,
        language: "ja",
        stepErrorCount: 0,
        phaseFailed: true,
        qaVerdict: "stale",
        interruptedBy: "timeout",
        failedPhases: ["verifier"],
        fileChangesApplied: true,
      },
    );
    expect(out).toContain("⏱️ **時間切れ**");
    expect(out).toContain("検証 フェーズが時間切れで終了しました");
    expect(out).toContain("適用済みの変更はそのまま残っています");
    expect(out).not.toContain("verifier フェーズ");
  });

  it("英語: shows a timeout line with the phase name", () => {
    const out = summarizePipelineResult(
      makeOutputs({ verifier: "⚠️ verifier failed: signal timed out" }),
      {
        simpleMode: true,
        language: "en",
        stepErrorCount: 0,
        phaseFailed: true,
        qaVerdict: "stale",
        interruptedBy: "timeout",
        failedPhases: ["verifier"],
        fileChangesApplied: true,
      },
    );
    expect(out).toContain("⏱️ **Timeout**");
    expect(out).toContain("The verification phase ended due to a timeout");
  });

  it("interruptedBy が 'error' のときは時間切れ行を出さない", () => {
    const out = summarizePipelineResult(
      makeOutputs({ verifier: "⚠️ verifier failed" }),
      {
        simpleMode: true,
        language: "ja",
        stepErrorCount: 0,
        phaseFailed: true,
        interruptedBy: "error",
        failedPhases: ["verifier"],
      },
    );
    expect(out).not.toContain("時間切れ");
  });
});

describe("R11: 表示確認(visual_qa)が完了しなかった場合（qaVerdict='failed'）", () => {
  it("日本語: 表示確認が未完了で最終状態が未確認だと伝える", () => {
    const out = summarizePipelineResult(
      makeOutputs({ verifier: "⚠️ verifier フェーズで問題が発生しました: 応答がタイムアウトしました" }),
      {
        simpleMode: true,
        language: "ja",
        stepErrorCount: 0,
        phaseFailed: true,
        qaVerdict: "failed",
        interruptedBy: "timeout",
        failedPhases: ["visual_qa"],
        fileChangesApplied: true,
      },
    );
    expect(out).toContain("表示確認（visual_qa）が完了しませんでした。最終状態は未確認です。");
    expect(out).toContain("プレビューで最終状態をご確認ください。");
    expect(out).not.toContain("検証が完了しませんでした");
    expect(out).not.toContain("修正が必要な場合があります");
    expect(out).not.toContain("一部の問題が検出されました");
  });

  it("英語: does not assert a verdict", () => {
    const out = summarizePipelineResult(
      makeOutputs({ verifier: "⚠️ verifier failed" }),
      {
        simpleMode: true,
        language: "en",
        stepErrorCount: 0,
        phaseFailed: true,
        qaVerdict: "failed",
        interruptedBy: "timeout",
        failedPhases: ["visual_qa"],
      },
    );
    expect(out).toContain("Visual QA did not complete. The final state has not been confirmed.");
    expect(out).toContain("Please review the final state in the preview.");
    expect(out).not.toContain("Verification did not complete");
    expect(out).not.toContain("You may need to make corrections");
    expect(out).not.toContain("Some issues were detected");
  });
});

describe("R11b: visual_qa を実行しないティア（qaVerdict='not-run'）", () => {
  it("日本語: 嘘の検証未完了警告を出さず、ツールエラー件数を情報表示する（実機 L2 のケース）", () => {
    const out = summarizePipelineResult(
      makeOutputs({
        coder: "Created src/App.tsx",
        verifier: "ビルドチェックも完了しており、エラーはありません",
      }),
      { simpleMode: true, language: "ja", stepErrorCount: 2, qaVerdict: "not-run" },
    );
    expect(out).not.toContain("検証が完了しませんでした");
    expect(out).not.toContain("表示確認");
    expect(out).not.toContain("プレビューで最終状態をご確認ください");
    expect(out).toContain("生成中に 2 件のツールエラーがありましたが、生成は完了しました。");
  });

  it("日本語: エラーが無ければ正常完了を出す", () => {
    const out = summarizePipelineResult(
      makeOutputs({ coder: "Created src/App.tsx", verifier: "エラーはありません" }),
      { simpleMode: true, language: "ja", stepErrorCount: 0, qaVerdict: "not-run", flowVerdict: "current" },
    );
    expect(out).toContain("正常に生成されました");
    expect(out).not.toContain("検証が完了しませんでした");
    expect(out).not.toContain("表示確認");
  });

  it("英語: no false verification warning for a not-run tier", () => {
    const out = summarizePipelineResult(
      makeOutputs({ coder: "Created src/App.tsx", verifier: "No errors found" }),
      { simpleMode: true, language: "en", stepErrorCount: 2, qaVerdict: "not-run" },
    );
    expect(out).not.toContain("Verification did not complete");
    expect(out).not.toContain("Visual QA");
    expect(out).not.toContain("review the final state in the preview");
    expect(out).toContain("2 tool error(s) occurred during generation");
  });

  it("日本語 technical: 表示確認の行を出さない", () => {
    const out = summarizePipelineResult(
      makeOutputs({ verifier: "No issues" }),
      { simpleMode: false, language: "ja", stepErrorCount: 0, qaVerdict: "not-run" },
    );
    expect(out).not.toContain("判定なし");
    expect(out).not.toContain("表示確認");
    expect(out).not.toContain("ビジュアルQA");
  });
});

describe("R12: タイムアウト行は実際の変更の有無で文言を変える", () => {
  it("変更あり: 適用済みの変更が残っていると伝える", () => {
    const out = summarizePipelineResult(
      makeOutputs({ verifier: "Verify" }),
      {
        simpleMode: true, language: "ja", stepErrorCount: 0,
        interruptedBy: "timeout", failedPhases: ["coder"], fileChangesApplied: true,
      },
    );
    expect(out).toContain("実装 フェーズが時間切れで終了しました（適用済みの変更はそのまま残っています）。");
  });

  it("変更なし: 適用済みと断定しない", () => {
    const out = summarizePipelineResult(
      makeOutputs({ verifier: "Verify" }),
      {
        simpleMode: true, language: "ja", stepErrorCount: 0,
        interruptedBy: "timeout", failedPhases: ["planner"], fileChangesApplied: false,
      },
    );
    expect(out).toContain("計画 フェーズがタイムアウトしたため終了しました。");
    expect(out).not.toContain("適用済みの変更");
  });

  it("英語: with no changes it does not claim changes were applied", () => {
    const out = summarizePipelineResult(
      makeOutputs({ verifier: "Verify" }),
      {
        simpleMode: true, language: "en", stepErrorCount: 0,
        interruptedBy: "timeout", failedPhases: ["planner"], fileChangesApplied: false,
      },
    );
    expect(out).toContain("The planning phase ended because it timed out.");
    expect(out).not.toContain("applied changes have been kept");
  });
});

describe("R13: ユーザー中断（aborted）は時間切れに化けない", () => {
  it("日本語: aborted では時間切れ行を出さない", () => {
    const out = summarizePipelineResult(
      makeOutputs({ verifier: "Verify" }),
      { simpleMode: true, language: "ja", stepErrorCount: 0, interruptedBy: "aborted" },
    );
    expect(out).not.toContain("時間切れ");
  });

  it("英語: aborted emits no timeout line", () => {
    const out = summarizePipelineResult(
      makeOutputs({ verifier: "Verify" }),
      { simpleMode: true, language: "en", stepErrorCount: 0, interruptedBy: "aborted" },
    );
    expect(out).not.toContain("Timeout");
  });
});

describe("R14: technical mode も qaVerdict / 中断を反映する", () => {
  it("日本語: stale は ❌ 失敗 ではなく判定が修正前であることを示す", () => {
    const out = summarizePipelineResult(
      makeOutputs({ verifier: "All good", visual_qa: "❌ FAIL: blank page" }),
      { simpleMode: false, language: "ja", stepErrorCount: 0, qaVerdict: "stale" },
    );
    expect(out).toContain("❌ **判定は修正前のもの**");
    expect(out).not.toContain("❌ **失敗**");
  });

  it("日本語: failed は表示確認が完了しなかったことを示す", () => {
    const out = summarizePipelineResult(
      makeOutputs({ verifier: "Verify" }),
      { simpleMode: false, language: "ja", stepErrorCount: 0, qaVerdict: "failed" },
    );
    expect(out).toContain("⚠️ **表示確認（visual_qa）が完了しませんでした**");
    expect(out).not.toContain("❌ **失敗**");
    expect(out).not.toContain("検証が完了しませんでした");
  });

  it("日本語: not-run は表示確認の行を出さない", () => {
    const out = summarizePipelineResult(
      makeOutputs({ verifier: "Verify" }),
      { simpleMode: false, language: "ja", stepErrorCount: 0, qaVerdict: "not-run" },
    );
    expect(out).not.toContain("ビジュアルQA");
    expect(out).not.toContain("判定なし");
    expect(out).not.toContain("検証が完了しませんでした");
  });

  it("日本語: technical 側にも時間切れ行を出す", () => {
    const out = summarizePipelineResult(
      makeOutputs({ verifier: "Verify" }),
      {
        simpleMode: false, language: "ja", stepErrorCount: 0,
        interruptedBy: "timeout", failedPhases: ["verifier"], fileChangesApplied: false,
      },
    );
    expect(out).toContain("⏱️ **時間切れ**");
    expect(out).toContain("検証 フェーズがタイムアウトしたため終了しました。");
  });

  it("英語: reflects stale / failed", () => {
    const stale = summarizePipelineResult(
      makeOutputs({ verifier: "All good", visual_qa: "❌ FAIL" }),
      { simpleMode: false, language: "en", stepErrorCount: 0, qaVerdict: "stale" },
    );
    expect(stale).toContain("❌ **Verdict is from before fixes**");
    expect(stale).not.toContain("❌ **Failed**");

    const failed = summarizePipelineResult(
      makeOutputs({ verifier: "Verify" }),
      { simpleMode: false, language: "en", stepErrorCount: 0, qaVerdict: "failed" },
    );
    expect(failed).toContain("⚠️ **Visual QA did not complete**");
    expect(failed).not.toContain("❌ **Failed**");
    expect(failed).not.toContain("No verdict");
  });
});

describe("R15: ランタイムフロー未検証を成功と報告しない", () => {
  const clean = () => makeOutputs({ verifier: "All good", visual_qa: "✅ PASS" });

  it("日本語: flowVerdict 未指定は不要な成功断言ではなく未検証を伝える", () => {
    const out = summarizePipelineResult(clean(), {
      simpleMode: true, language: "ja", stepErrorCount: 0,
    });
    expect(out).not.toContain("正常に生成されました");
    expect(out).toContain("生成完了（動作未検証）— 画面の表示確認のみで、ボタン操作などの動作は検証していません。");
  });

  it("日本語: not-run と stale は未検証として扱う", () => {
    for (const flowVerdict of ["not-run", "stale"] as const) {
      const out = summarizePipelineResult(clean(), {
        simpleMode: true, language: "ja", stepErrorCount: 0, flowVerdict,
      });
      expect(out).not.toContain("正常に生成されました");
      expect(out).toContain("生成完了（動作未検証）");
    }
  });

  it("英語: not-run reports runtime behaviour as unverified", () => {
    const out = summarizePipelineResult(clean(), {
      simpleMode: true, language: "en", stepErrorCount: 0, flowVerdict: "not-run",
    });
    expect(out).not.toContain("Generated successfully");
    expect(out).toContain("Generated — runtime behaviour not verified (only the rendered screen was checked).");
  });

  it("current なら従来どおり成功を報告する", () => {
    const out = summarizePipelineResult(clean(), {
      simpleMode: true, language: "ja", stepErrorCount: 0, flowVerdict: "current",
    });
    expect(out).toContain("✅ **ステータス**: 正常に生成されました");
    expect(out).not.toContain("動作未検証");
  });

  it("既存の検証失敗・stale 分岐はフロー判定より優先される", () => {
    const verificationFailed = summarizePipelineResult(
      makeOutputs({ verifier: "3 errors found", visual_qa: "✅ PASS" }),
      { simpleMode: true, language: "ja", stepErrorCount: 0, flowVerdict: "current" },
    );
    expect(verificationFailed).toContain("一部の問題が検出されました");
    expect(verificationFailed).not.toContain("正常に生成されました");

    const stale = summarizePipelineResult(
      makeOutputs({ verifier: "All good", visual_qa: "❌ FAIL" }),
      {
        simpleMode: true, language: "ja", stepErrorCount: 0,
        qaVerdict: "stale", flowVerdict: "failed",
      },
    );
    expect(stale).toContain("検証で問題が指摘され、修正を適用しました");
    expect(stale).not.toContain("動作検証に失敗");
  });

  it("日本語: flowNote があれば実行時検証が走らなかった理由を出す", () => {
    const out = summarizePipelineResult(clean(), {
      simpleMode: true, language: "ja", stepErrorCount: 0,
      flowVerdict: "not-run", flowNote: "preview not ready",
    });
    expect(out).toContain("preview not ready");
    expect(out).toContain("走りませんでした");
  });

  it("英語: flowNote があれば flow gate did not run と理由を出す", () => {
    const out = summarizePipelineResult(clean(), {
      simpleMode: true, language: "en", stepErrorCount: 0,
      flowVerdict: "not-run", flowNote: "preview not ready",
    });
    expect(out).toContain("flow gate did not run: preview not ready");
  });

  it("flowNote が無ければ既存の未検証の文言を保つ", () => {
    const ja = summarizePipelineResult(clean(), {
      simpleMode: true, language: "ja", stepErrorCount: 0, flowVerdict: "not-run",
    });
    expect(ja).not.toContain("走りませんでした");
    expect(ja).toContain("生成完了（動作未検証）— 画面の表示確認のみで、ボタン操作などの動作は検証していません。");

    const en = summarizePipelineResult(clean(), {
      simpleMode: true, language: "en", stepErrorCount: 0, flowVerdict: "not-run",
    });
    expect(en).not.toContain("flow gate did not run");
    expect(en).toContain("Generated — runtime behaviour not verified (only the rendered screen was checked).");
  });

  it("ツールエラーがあっても flowNote の理由を出す", () => {
    const out = summarizePipelineResult(clean(), {
      simpleMode: true, language: "ja", stepErrorCount: 1,
      stepErrorTools: ["get_errors"], flowVerdict: "not-run", flowNote: "preview not ready",
    });
    expect(out).toContain("get_errors");
    expect(out).toContain("preview not ready");
    expect(out).toContain("走りませんでした");
  });
});

describe("R16: ランタイムフロー検証の失敗をアサーション名とともに報告する", () => {
  const failures = ["save entry persists after reload", "total updates after a second entry"];
  const clean = () => makeOutputs({ verifier: "All good", visual_qa: "✅ PASS" });

  it("日本語: 失敗と各アサーション名を列挙する", () => {
    const out = summarizePipelineResult(clean(), {
      simpleMode: true, language: "ja", stepErrorCount: 0,
      flowVerdict: "failed", flowFailures: failures,
    });
    expect(out).toContain("❌ **ステータス**: 生成完了（動作検証に失敗）");
    for (const failure of failures) {
      expect(out).toContain(`- ${failure}`);
    }
    expect(out).not.toContain("正常に生成されました");
  });

  it("英語: failed lists each assertion name", () => {
    const out = summarizePipelineResult(clean(), {
      simpleMode: true, language: "en", stepErrorCount: 0,
      flowVerdict: "failed", flowFailures: failures,
    });
    expect(out).toContain("❌ **Status**: Generated — runtime verification failed");
    for (const failure of failures) {
      expect(out).toContain(`- ${failure}`);
    }
    expect(out).not.toContain("Generated successfully");
  });

  it("flowFailures が空なら箇条書きを出さない（名前を捏造しない）", () => {
    const out = summarizePipelineResult(clean(), {
      simpleMode: true, language: "ja", stepErrorCount: 0,
      flowVerdict: "failed", flowFailures: [],
    });
    expect(out).toContain("生成完了（動作検証に失敗）");
    expect(out).not.toContain("\n- ");
  });
});

describe("R17: 失敗ツールを匿名の件数ではなく名前で報告する", () => {
  const clean = () => makeOutputs({ verifier: "Verification passed", visual_qa: "✅ PASS" });

  it("日本語: ツール名を列挙し、件数表示を使わない", () => {
    const out = summarizePipelineResult(clean(), {
      simpleMode: true, language: "ja", stepErrorCount: 2,
      flowVerdict: "current", stepErrorTools: ["get_errors", "apply_artifact"],
    });
    expect(out).toContain("生成中に次のツールでエラーが発生しました: get_errors, apply_artifact（生成は完了しました）。");
    expect(out).not.toContain("2 件のツールエラー");
  });

  it("英語: lists unique tool names instead of a count", () => {
    const out = summarizePipelineResult(clean(), {
      simpleMode: true, language: "en", stepErrorCount: 2,
      flowVerdict: "current", stepErrorTools: ["get_errors", "apply_artifact"],
    });
    expect(out).toContain("get_errors, apply_artifact");
    expect(out).not.toContain("2 tool error(s)");
  });

  it("stepErrorTools が空なら従来の件数表示にフォールバックする", () => {
    const out = summarizePipelineResult(clean(), {
      simpleMode: true, language: "ja", stepErrorCount: 3,
      flowVerdict: "current", stepErrorTools: [],
    });
    expect(out).toContain("3 件のツールエラー");
  });
});

describe("R18: フロー検証失敗は汎用ツールエラー行より優先される", () => {
  const failures = ["save entry persists after reload", "total updates after a second entry"];
  const clean = () => makeOutputs({ verifier: "All good", visual_qa: "✅ PASS" });

  it("日本語: run_flow_test の失敗が step エラーでもアサーション名を報告する", () => {
    const out = summarizePipelineResult(clean(), {
      simpleMode: true, language: "ja",
      stepErrorCount: 1, stepErrorTools: ["run_flow_test"],
      flowVerdict: "failed", flowFailures: failures,
    });
    expect(out).toContain("❌ **ステータス**: 生成完了（動作検証に失敗）");
    for (const failure of failures) {
      expect(out).toContain(`- ${failure}`);
    }
    expect(out).not.toContain("件のツールエラー");
    expect(out).toContain("次のツールでエラーが発生しました: run_flow_test");
    expect(out.indexOf("生成完了（動作検証に失敗）")).toBeLessThan(
      out.indexOf("次のツールでエラーが発生しました"),
    );
  });

  it("日本語: stepErrorTools が空でもフロー失敗が件数行より優先される", () => {
    const out = summarizePipelineResult(clean(), {
      simpleMode: true, language: "ja",
      stepErrorCount: 3, stepErrorTools: [],
      flowVerdict: "failed", flowFailures: failures,
    });
    expect(out).toContain("生成完了（動作検証に失敗）");
    expect(out).toContain(`- ${failures[0]}`);
    expect(out).toContain("3 件のツールエラー");
    expect(out.indexOf(`- ${failures[failures.length - 1]}`)).toBeLessThan(
      out.indexOf("3 件のツールエラー"),
    );
  });

  it("英語: a failed flow verdict outranks the generic tool-error line", () => {
    const out = summarizePipelineResult(clean(), {
      simpleMode: true, language: "en",
      stepErrorCount: 1, stepErrorTools: ["run_flow_test"],
      flowVerdict: "failed", flowFailures: failures,
    });
    expect(out).toContain("❌ **Status**: Generated — runtime verification failed");
    for (const failure of failures) {
      expect(out).toContain(`- ${failure}`);
    }
    expect(out).toContain("Tool errors occurred during generation: run_flow_test");
    expect(out.indexOf("Generated — runtime verification failed")).toBeLessThan(
      out.indexOf("Tool errors occurred during generation"),
    );
  });

  it("英語: stepErrorTools が空でもフロー失敗が件数行より優先される", () => {
    const out = summarizePipelineResult(clean(), {
      simpleMode: true, language: "en",
      stepErrorCount: 3, stepErrorTools: [],
      flowVerdict: "failed", flowFailures: failures,
    });
    expect(out).toContain("Generated — runtime verification failed");
    expect(out).toContain(`- ${failures[0]}`);
    expect(out).toContain("3 tool error(s)");
    expect(out.indexOf(`- ${failures[failures.length - 1]}`)).toBeLessThan(
      out.indexOf("3 tool error(s)"),
    );
  });

  it("フロー失敗でなければ従来どおりツールエラー行を出す（他分岐の非回帰）", () => {
    const out = summarizePipelineResult(clean(), {
      simpleMode: true, language: "ja",
      stepErrorCount: 2, stepErrorTools: ["get_errors"],
      flowVerdict: "current",
    });
    expect(out).toContain("✅ **ステータス**: 正常に生成されました");
    expect(out).toContain("生成中に次のツールでエラーが発生しました: get_errors");
    expect(out.indexOf("✅ **ステータス**: 正常に生成されました")).toBeLessThan(
      out.indexOf("生成中に次のツールでエラーが発生しました"),
    );
    expect(out).not.toContain("動作検証に失敗");
  });
});

describe("R19: 実行時フロー判定がツールエラー通知より優先する", () => {
  const clean = () => makeOutputs({ verifier: "All good", visual_qa: "✅ PASS" });

  it("日本語: current なら成功行の後にツールエラー行を添える", () => {
    const out = summarizePipelineResult(clean(), {
      simpleMode: true, language: "ja",
      stepErrorCount: 1, stepErrorTools: ["read_file"],
      flowVerdict: "current",
    });
    expect(out).toContain("✅ **ステータス**: 正常に生成されました");
    expect(out).toContain("生成中に次のツールでエラーが発生しました: read_file（生成は完了しました）。");
    expect(out.indexOf("✅ **ステータス**: 正常に生成されました")).toBeLessThan(
      out.indexOf("生成中に次のツールでエラーが発生しました"),
    );
    expect(out.match(/ℹ️ \*\*ステータス\*\*/g)).toHaveLength(1);
  });

  it("英語: current keeps the success line followed by the tool-error notice", () => {
    const out = summarizePipelineResult(clean(), {
      simpleMode: true, language: "en",
      stepErrorCount: 1, stepErrorTools: ["read_file"],
      flowVerdict: "current",
    });
    expect(out).toContain("✅ **Status**: Generated successfully");
    expect(out).toContain("ℹ️ **Status**: Tool errors occurred during generation: read_file (the generation completed).");
    expect(out.indexOf("✅ **Status**: Generated successfully")).toBeLessThan(
      out.indexOf("ℹ️ **Status**: Tool errors occurred during generation"),
    );
  });

  it("not-run のツールエラー行は従来どおり単独のステータス行", () => {
    for (const language of ["ja", "en"] as const) {
      const out = summarizePipelineResult(clean(), {
        simpleMode: true, language,
        stepErrorCount: 1, stepErrorTools: ["read_file"],
        flowVerdict: "not-run",
      });
      expect(out).toContain(language === "ja" ? "生成中に次のツールでエラーが発生しました" : "Tool errors occurred during generation");
      expect(out).not.toContain("✅ **Status**: Generated successfully");
      expect(out).not.toContain("✅ **ステータス**: 正常に生成されました");
      expect(out).not.toContain("❌ **Status**: Generated — runtime verification failed");
      expect(out).not.toContain("❌ **ステータス**: 生成完了（動作検証に失敗）");
    }
  });
});

// ── サマリの未到達分岐（概要抽出 / 警告ヒント / technical の各ステータス） ────

describe("summarizePipelineResult: 概要抽出とステータス行の残り分岐", () => {
  it("simple(日): planner の summary 行をアプリ概要として抜き出す", () => {
    const out = summarizePipelineResult(
      makeOutputs({ planner: "summary: タスク管理アプリを生成" }),
      { simpleMode: true, language: "ja", stepErrorCount: 0 },
    );
    expect(out).toContain("**アプリ概要**: タスク管理アプリを生成");
  });

  it("simple(英): planner の summary 行を App Overview として抜き出す", () => {
    const out = summarizePipelineResult(
      makeOutputs({ planner: "summary: a task management app" }),
      { simpleMode: true, language: "en", stepErrorCount: 0 },
    );
    expect(out).toContain("**App Overview**: a task management app");
  });

  it("simple(英): 警告があっても生成は成功と伝え、ヒント行を添える", () => {
    const out = summarizePipelineResult(
      makeOutputs({ verifier: "⚠️ Warning: unused import", visual_qa: "✅ PASS" }),
      { simpleMode: true, language: "en", stepErrorCount: 0, flowVerdict: "current" },
    );
    expect(out).toContain("✅ **Status**: Generated successfully");
    expect(out).toContain("💡 **Tip**: Some warnings were found, but the app should work.");
    expect(out).not.toContain("Errors were detected");
  });

  it("technical(日): visual_qa が PASS なら ✅ パスと明示する", () => {
    const out = summarizePipelineResult(
      makeOutputs({ verifier: "No issues", visual_qa: "✅ PASS" }),
      { simpleMode: false, language: "ja", stepErrorCount: 0 },
    );
    expect(out).toContain("✅ **パス**: 問題なし");
    expect(out).not.toContain("❌ **失敗**");
    expect(out).not.toContain("⚠️ **警告付きパス**");
  });

  it("technical(英): visual_qa が ❌ なら ❌ Failed と明示する", () => {
    const out = summarizePipelineResult(
      makeOutputs({ verifier: "All good", visual_qa: "❌ FAIL: blank page" }),
      { simpleMode: false, language: "en", stepErrorCount: 0 },
    );
    expect(out).toContain("❌ **Failed**: Issues detected");
    expect(out).not.toContain("⚠️ **Passed with warnings**");
  });

  it("technical(英): 問題が無ければ ✅ Passed と明示する", () => {
    const out = summarizePipelineResult(
      makeOutputs({ verifier: "No issues", visual_qa: "✅ PASS" }),
      { simpleMode: false, language: "en", stepErrorCount: 0 },
    );
    expect(out).toContain("✅ **Passed**: No issues");
    expect(out).not.toContain("❌ **Failed**");
  });

  it("technical(英): 変更を適用したままのタイムアウトはその旨を伝える", () => {
    const out = summarizePipelineResult(
      makeOutputs({ verifier: "Verify" }),
      {
        simpleMode: false,
        language: "en",
        stepErrorCount: 0,
        interruptedBy: "timeout",
        failedPhases: ["coder"],
        fileChangesApplied: true,
      },
    );
    expect(out).toContain(
      "⏱️ **Timeout**: The coding phase ended due to a timeout (applied changes have been kept).",
    );
  });
  it("フェーズ出力が1つも無ければ空文字を返す", () => {
    expect(summarizePipelineResult({}, { simpleMode: true, language: "ja" })).toBe("");
    expect(
      summarizePipelineResult(
        { coder: { label: "coder", text: "   " } },
        { simpleMode: false, language: "en" },
      ),
    ).toBe("");
  });
});

describe("getErrorHint: WebKit 'Load failed' を network として扱う", () => {  it("'Load failed' は networkError を返す（CORS ヘッダ無しエラー応答の対策）", () => {
    const hint = getErrorHint("openai", { model: "gpt-5.6-luna" }, new Error("Load failed"));
    expect(hint).toBe(i18n.t("chat.error.networkError"));
  });

  it("'TypeError: Load failed' も networkError を返す", () => {
    const hint = getErrorHint("openai", null, new TypeError("Load failed"));
    expect(hint).toBe(i18n.t("chat.error.networkError"));
  });
});

// ollama は getErrorHint の network 分岐の先頭条件（provider === 'ollama'）で短絡するが、
// その network 分岐の前には 429 / auth / model / timeout の先行分岐がある。
// したがって短絡が効くのは「先行分岐（429/auth/model/timeout）に該当しない」エラーに限られ、
// それらに該当するエラーはメッセージ内容に関わらず先行分岐のヒントが返る。
// `load failed` の分類検証は上記の「Load failed」describe の2ケースが担う。
describe("getErrorHint: ollama プロバイダの短絡", () => {
  it("先行分岐に該当しないエラーはメッセージ内容に関わらず接続確認ヒントを返す", () => {
    const hint = getErrorHint("ollama", { model: "llama3.2" }, new Error("Load failed"));
    expect(hint).toBe(
      i18n.t("chat.error.checkOllamaConnection", {
        endpoint: "http://localhost:11434/v1",
        model: "llama3.2",
      }),
    );
  });

  it("先行分岐に該当しない範囲なら無関係なエラーメッセージでも同じ checkOllamaConnection を返す", () => {
    const hint = getErrorHint("ollama", { model: "llama3.2" }, new Error("unrelated failure"));
    expect(hint).toBe(
      i18n.t("chat.error.checkOllamaConnection", {
        endpoint: "http://localhost:11434/v1",
        model: "llama3.2",
      }),
    );
  });

  it("先行分岐（429）が優先され、ollama ヒントではなく rateLimit を返す", () => {
    const hint = getErrorHint("ollama", { model: "llama3.2" }, new Error("429 rate limit"));
    expect(hint).toBe(i18n.t("chat.error.rateLimit"));
  });
});

// プロバイダー設定・APIキー・モデル起因エラーのヒント分岐
describe("getErrorHint: プロバイダー設定 / APIキー / モデル起因のヒント", () => {
  it("APIキー無効・認証エラーは apiKeyInvalid を返す", () => {
    const hint = getErrorHint(
      "openai",
      { model: "gpt-4o" },
      new Error("401 Unauthorized: invalid api key"),
    );
    expect(hint).toBe(i18n.t("chat.error.apiKeyInvalid"));
  });

  it("モデル未検出はモデル名入りの詳細ヒントを返す", () => {
    const hint = getErrorHint(
      "anthropic",
      { model: "claude-sonnet-4-5" },
      new Error("model not found"),
    );
    expect(hint).toBe(
      i18n.t("chat.error.modelNotFoundDetailed", { model: "claude-sonnet-4-5" }),
    );
  });

  it("モデル名が取れない場合はプレースホルダ無しの文面を返す", () => {
    const hint = getErrorHint("google", null, new Error("The model does not exist"));
    expect(hint).toBe(i18n.t("chat.error.modelNotFound"));
  });

  it("タイムアウトは timeout ヒントを返す", () => {
    const hint = getErrorHint(
      "aws-bedrock",
      { model: "claude-sonnet-4" },
      new Error("Request timeout"),
    );
    expect(hint).toBe(i18n.t("chat.error.timeout"));
  });

  it("該当しないエラーはプロバイダー設定の確認を促す", () => {
    const hint = getErrorHint(
      "google",
      { model: "gemini-2.5-pro" },
      new Error("something went sideways"),
    );
    expect(hint).toBe(
      i18n.t("chat.error.checkProviderSettings", { provider: providerLabels.google }),
    );
  });
});
