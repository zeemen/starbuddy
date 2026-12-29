// 判分之后留在页面上的题目与学生自己的作答（specs/practice-keep-item）：错题再练与复测共用，只读。
//   - 只显示作答前已经给学生看过的题面，和这张票据实际交上去的那份作答；不知道、也不显示标准答案与对错在哪；
//   - 选过的选项用文字标出，不用颜色区分对错；
//   - 题面与学生自己写的字都放在 data-item-text 里，其余文字来自 src/shell/copy.ts。
import type { Answer } from '../lib/diagnosis.ts';
import { RichParagraphs, RichRuns } from '../shell/RichItem.tsx';
import { TextStem } from './TextAnswer.tsx';
import type { ItemView } from './view.ts';

/** 题面：富文本、简答（按换行分段）、纯文字三种写法；作答前后共用 */
export function ItemStem({ item, testId }: { item: ItemView; testId: string }) {
  if (item.rich) return <div data-testid={testId} data-item-text="stem" className="item-rich"><RichParagraphs stem={item.rich.stem} /></div>;
  if (item.format === 'text') return <TextStem stem={item.stem} testId={testId} />;
  return <p data-testid={testId} data-item-text="stem">{item.stem}</p>;
}

export function AnsweredItem({ item, answer, testId, copy }: {
  item: ItemView; answer: Answer; testId: string;
  copy: { itemHeading: string; myAnswer: string; chosen: string };
}) {
  const picked = 'choice' in answer ? answer.choice : [];
  return (
    <div className="answered-item" data-testid={testId}>
      <h3>{copy.itemHeading}</h3>
      <ItemStem item={item} testId={`${testId}-stem`} />
      {item.options ? (
        <ul>
          {item.options.map((o, i) => {
            const rich = item.rich?.options?.[i];
            return (
              <li key={o.key}>
                <span data-value="option-key">{o.key}</span>{' '}
                <span data-item-text="option">{rich && rich.key === o.key ? <RichRuns runs={rich.content} /> : o.text}</span>
                {picked.includes(o.key) ? <>{' '}<strong data-testid={`${testId}-chosen`}>{copy.chosen}</strong></> : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      {'text' in answer ? (
        <>
          <h3>{copy.myAnswer}</h3>
          <p data-testid={`${testId}-mine`} data-item-text="answer">{answer.text}</p>
        </>
      ) : null}
    </div>
  );
}
