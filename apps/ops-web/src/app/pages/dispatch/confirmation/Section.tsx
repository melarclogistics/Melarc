import { useContext } from 'react';

import { Panel, type PanelProps } from '../../../../components/ui/panel/Panel';
import { InSidePanel } from '../../../../components/ui/side-panel/side-panel-context';

/**
 * A section of the record: a panel whose heading is one level under the record's own, **whether the record is a page (its code is the level-one heading, a section is level two) or sits in the queue's side
 * panel (the panel's heading is level two, a section is level three)**, so that the outline of the page stays in order wherever the record is read.
 */
export function Section(props: Omit<PanelProps, 'headingLevel'>) {
  const inPanel = useContext(InSidePanel);
  return <Panel {...props} headingLevel={inPanel ? 3 : 2} />;
}
