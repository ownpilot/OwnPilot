/** A note on the canvas; it does not run. */

import { StickyNote } from '../../icons';
import { NodePanel, nodeForm, type NodeConfigPanelProps } from '../NodePanel';
import { Field, TextField } from '../panel-fields';

const COLORS = [
  { value: 'yellow', label: 'Yellow', dot: 'bg-yellow-400' },
  { value: 'blue', label: 'Blue', dot: 'bg-blue-400' },
  { value: 'green', label: 'Green', dot: 'bg-green-400' },
  { value: 'pink', label: 'Pink', dot: 'bg-pink-400' },
];

interface StickyNoteNodeData {
  text: string;
  color: string;
}

export function StickyNoteConfigPanel(props: NodeConfigPanelProps) {
  const { data, set } = nodeForm<StickyNoteNodeData>(props);

  return (
    <NodePanel
      {...props}
      title="Sticky Note"
      icon={StickyNote}
      color="yellow"
      labelName="Title"
      descriptionPlaceholder={null}
      hasOutput={false}
      runs={false}
      deleteLabel="Delete Note"
    >
      <TextField
        label="Content"
        value={data.text}
        onChange={(text) => set({ text })}
        placeholder="Write a note..."
        rows={6}
      />
      <Field label="Color">
        <div className="flex gap-2">
          {COLORS.map(({ value, label, dot }) => (
            <button
              key={value}
              onClick={() => set({ color: value })}
              className={`w-8 h-8 rounded-full ${dot} border-2 transition-all ${
                (data.color ?? 'yellow') === value
                  ? 'border-text-primary dark:border-dark-text-primary scale-110'
                  : 'border-transparent hover:scale-105'
              }`}
              title={label}
            />
          ))}
        </div>
      </Field>
    </NodePanel>
  );
}
