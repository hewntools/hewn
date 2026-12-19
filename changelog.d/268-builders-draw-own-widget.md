### Changes

- **Builders draw a tool's own widget.** Ask for a tool with a widget, or for widgets on one you have, and Hewn's builder now draws it in the tool's own look: its colours, its type and its picture made small, one glance per size. Before, it reached for one of the five card templates, which stay supported for a plain card. The Skill "build a Hewn tool" teaches agents the same. See [Tools](docs/capabilities.md).

### Safety and limits

- **What a widget can do, in the threat model.** It shows what its tool keeps and can't send it anywhere. A widget drawn to look like one of Hewn's own controls still only runs its own tool's operations or opens its tool. See [Threat model](docs/threat-model.md).
