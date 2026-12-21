import React from 'react';
import { Check } from 'lucide-react';

export interface PathStep {
  key: string;
  label: string;
}

interface SalesforcePathProps {
  steps: PathStep[];
  currentKey: string;
  errorKey?: string;
}

export const SalesforcePath: React.FC<SalesforcePathProps> = ({
  steps,
  currentKey,
  errorKey,
}) => {
  const currentIdx = steps.findIndex((s) => s.key === currentKey);

  return (
    <div className="flex w-full overflow-x-auto rounded-lg border border-[#DDDBDA] bg-white p-2">
      <div className="flex w-full min-w-max items-center gap-1">
        {steps.map((step, idx) => {
          const isError = errorKey && step.key === errorKey && currentKey === errorKey;
          const isCompleted = !isError && currentIdx > idx;
          const isCurrent = !isError && currentIdx === idx;

          let bg = 'bg-[#ECEBEA] text-[#444444]';
          if (isError) bg = 'bg-[#BA0517] text-white';
          else if (isCompleted) bg = 'bg-[#2E844A] text-white';
          else if (isCurrent) bg = 'bg-[#014486] text-white';

          return (
            <div
              key={step.key}
              className={`relative flex flex-1 items-center justify-center gap-1.5 rounded-full px-4 py-1.5 text-xs font-semibold transition ${bg}`}
            >
              {isCompleted && <Check className="h-3.5 w-3.5 shrink-0" />}
              <span className="whitespace-nowrap">{step.label}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
};
