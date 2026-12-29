import { Button } from '@/components/ui/button'
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxTrigger,
} from '@/components/ui/combobox'

export function PersonPicker({
  people,
  value,
  onChange,
  disabled,
  label,
  placeholder = label,
}: {
  people: { value: string; label: string }[]
  value: string
  onChange: (value: string) => void
  disabled?: boolean
  label: string
  placeholder?: string
}) {
  const selected = value ? people.find((item) => item.value === value) : null
  return (
    <Combobox
      items={people}
      value={selected ?? null}
      disabled={disabled}
      isItemEqualToValue={(a, b) => a.value === b.value}
      itemToStringLabel={(item) => item.label}
      itemToStringValue={(item) => item.value}
      filter={(item, query) => item.label.includes(query.trim())}
      onValueChange={(next) => {
        if (next) onChange(next.value)
      }}
    >
      <ComboboxTrigger
        aria-label={label}
        render={
          <Button
            type="button"
            variant="outline"
            className="w-full min-h-10 h-auto justify-between whitespace-normal wrap-anywhere"
          />
        }
      >
        {selected?.label || placeholder}
      </ComboboxTrigger>
      <ComboboxContent className="app-overlay min-w-0">
        <ComboboxInput
          aria-label="搜索班级成员"
          placeholder="搜索姓名"
          showTrigger={false}
          className="min-h-10"
        />
        <ComboboxEmpty>没有匹配的班级成员</ComboboxEmpty>
        <ComboboxList>
          {(item: (typeof people)[number]) => (
            <ComboboxItem
              key={item.value}
              value={item}
              className="min-h-10 wrap-anywhere"
              onPointerDownCapture={(event) => {
                // WebKit suppresses the tap's click if the touch pointerdown is canceled.
                if (event.pointerType === 'touch') event.preventBaseUIHandler()
              }}
            >
              {item.label}
            </ComboboxItem>
          )}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  )
}
