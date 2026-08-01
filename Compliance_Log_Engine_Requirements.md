# IGA Compliance Log Engine - Detailed Functional Requirements (Developer Specification)

## 1. Objective
Replace all paper compliance logs with a configurable compliance log engine. Managers must be able to build, edit, and retire log templates without requiring software development.

## 2. Existing System Flow
`Order Guide` -> `Checklist Template` -> `Roster Template` -> `Generated Roster` -> `Assigned Employee` -> `Task Completion`

## 3. Proposed End-to-End Architecture
Here is the workflow mapping the intake of task sources to the checklist execution and validation:

```mermaid
graph TD
    OG[Order Guide] --> CT[Checklist Template]
    CLT[Compliance Log Templates] --> CT
    MT[Manual Tasks] --> CT
    
    CT --> RT[Roster Template]
    RT --> DRG[Daily Roster Generation]
    DRG --> AE[Assigned Employee]
    AE --> ECS[Employee Checklist Screen]
    
    ECS --> TI[Task Item]
    ECS --> OI[Order Item]
    ECS --> CL[Compliance Log]
    
    TI --> TI_C[Complete]
    OI --> OI_SO[Submit Order]
    CL --> CL_ODF[Open Dynamic Form]
    
    CL_ODF --> VR{Validation Rules}
    VR -->|Pass| SS[Save & Sign]
    VR -->|Fail| CA[Corrective Action]
    
    SS --> MR[Manager Review]
    CA --> MR
    
    MR --> AH[Audit History]
```

## 4. New Module - Compliance Logs
* **Purpose**: Store reusable compliance log templates only. Employees never complete logs directly from this module (they are completed from their rostered checklists).
* **Screens**:
  1. **Template List**: View all active and archived templates.
  2. **Create Template**: Builder screen to construct a new template and its fields.
  3. **Edit Template**: Update configurations of existing templates (draft or active).
  4. **Archive Template**: Retire old templates (preserves historic log submissions).
  5. **Reports**: Access, filter, and export completed logs.

## 5. Template Configuration
A template contains the following metadata and parameters:
* **Template Name**: Unique name of the compliance log.
* **Description**: Detailed guidelines/instructions for the staff.
* **Department**: Department mapping (e.g., Bakery, Deli, Front End).
* **Category**: Logging category (e.g., Food Safety, Work Health & Safety).
* **Status**: Active / Inactive / Archived.
* **Frequency**: How often the log must be filled (Daily, Twice Daily, Weekly, Fortnightly, Monthly, Quarterly, Yearly, Custom).
* **Shift**: Shift mapping (Morning, Afternoon, Night, Any).
* **Days of Week**: Specific days this log applies.
* **Effective Date**: Start date when this template becomes active.
* **Expiry Date**: Optional end date for the template.
* **Manager Approval Required**: Boolean flag determining if a manager must review and sign off.
* **Employee Signature Required**: Boolean flag to enforce employee sign-off.
* **Manager Signature Required**: Boolean flag to enforce manager sign-off.
* **Photo Required**: Boolean flag to enforce photo upload.
* **Corrective Action Required on Failure**: Enforce capturing corrective action if validation fails.
* **Notification Recipients**: Users/roles to alert upon submission, overdue, or failure.

## 6. Dynamic Form Builder
The log builder must support the following form field types:
* **Single Line Text**: Simple text input.
* **Multi Line Text**: Text area for detailed notes.
* **Number**: Integer inputs.
* **Decimal**: Float inputs.
* **Currency**: Monetary inputs.
* **Date**: Date picker.
* **Time**: Time picker.
* **Dropdown**: Select dropdown with custom options.
* **Multi-select**: Checkbox lists or multiple selection dropdown.
* **Checkbox**: Binary boolean toggle.
* **Yes/No**: Binary radio/button selection.
* **Temperature**: Dedicated input for temperature checks (supports decimals & validation bounds).
* **Weight**: Dedicated input for weight checks.
* **Signature**: Digital drawing canvas for signature input.
* **Photo Upload**: Image capture and upload.
* **File Upload**: General document attachments (PDF, images, etc.).
* **Grid/Table**: Sub-form grid layout for multi-row data entry.
* **Calculated Field**: Read-only formula-based numeric field.
* **Section Header**: Visual grouping element.

## 7. Grid Builder
Allows managers to configure structured tables (grids) for multi-item logs (e.g., Goods Inward, Temperature Logs, Net Weight sheets).
* **Configurable Properties**: Columns, column type, mandatory flag, default value, and column-specific validation.
* **UI Controls**: Add/remove rows dynamically during completion.

## 8. Validation Engine
Enforces data integrity and safety compliance at the point of entry:
* **Mandatory fields**: Enforce presence of data.
* **Minimum value / Maximum value**: Numeric boundary limits.
* **Accepted range**: Safe ranges (e.g., Cold Food Temperature must be between 0°C and 5°C).
* **Regex/Text validation**: Match string formats.
* **Duplicate prevention**: Prevent submitting duplicate logs/records within a timeframe.
* **Conditional mandatory fields**: Fields that become mandatory depending on other inputs (e.g., if a checkbox is checked).
* **Fail Safe Flow**: If input is outside range:
  $$\text{Value Outside Safe Range} \longrightarrow \text{Show Warning} \longrightarrow \text{Require Corrective Action} \longrightarrow \text{Optional Manager Approval}$$

## 9. Checklist Configuration
Checklist templates are container lists that mix multiple item types:
1. **TASK**: Generic checkable list items.
2. **ORDER**: Linking to category-based product order guides.
3. **COMPLIANCE LOG**: References to compliance log templates.

* **Sequence Controls**: Managers can drag & drop items to reorder the checklists.

## 10. Roster Configuration & Generation
* **Roster Template linking**: Assign specific Checklist Templates to shifts.
* **Generation**: The system automatically instantiates employee-specific checklists daily.
* **Conditional Visibility**: Log frequency/shift settings determine exactly when the log is displayed.
  * *Example 1*: Morning Shift $\rightarrow$ Morning Temperature Log.
  * *Example 2*: Delivery Shift $\rightarrow$ Goods Inward Log.
  * *Example 3*: Weekly Monday $\rightarrow$ Scale Calibration.

## 11. Notifications
System alerts triggered dynamically:
* **Task Assigned**: Sent to employees when a checklist is generated for their shift.
* **Log Overdue**: Alerts when a log is not completed by its scheduled cut-off.
* **Validation Failure**: Immediate alert to supervisor/manager when an out-of-range value is logged.
* **Manager Approval Pending**: Sent when a submission requires manager review.
* **Log Rejected / Approved**: Alerts back to the submitting employee after review.

## 12. Permissions Matrix
Role-based access control table:

| Function | Owner | Manager | Supervisor | Staff |
| :--- | :---: | :---: | :---: | :---: |
| **Create Templates** | Y | Y | N | N |
| **Edit Templates** | Y | Y | N | N |
| **Assign to Checklist** | Y | Y | Y | N |
| **Complete Logs** | Y | Y | Y | Y |
| **Approve Failed Logs** | Y | Y | Y | N |
| **View Reports** | Y | Y | Y | Limited |

* *Note*: "Limited" reports view allows staff to see only their own historical submissions.

## 13. Database Entities (ER Model Components)
* **ComplianceLogTemplate**: Defines the overall compliance log layout and settings.
* **ComplianceField**: Individual input elements configured for a template.
* **ComplianceFieldValidation**: Validation rules tied to a field.
* **ComplianceSchedule**: Timing, frequency, and shift associations.
* **ChecklistItem**: The checklist instance containing tasks/orders/logs.
* **ChecklistItemType**: Enum distinguishing TASK, ORDER, and COMPLIANCE LOG.
* **ComplianceSubmission**: The main log submission record containing metadata.
* **ComplianceSubmissionValue**: The individual cell values submitted for the fields.
* **CorrectiveAction**: Details captured when logs fail validation checks.
* **Approval**: Manager approvals tracking record.
* **Attachment**: References to uploaded photos/files.
* **DigitalSignature**: Hand-drawn signature verification data.
* **AuditHistory**: Versioning logs and template change trails.

## 14. Phase 1 Target Templates
The system must be pre-configured/ready to support these essential logs:
1. **Goods Inward Summary**: Checking incoming stock temperature, visual quality, and package integrity.
2. **Weekly Cold & Hot Temperature Checks**: Temperature monitoring of display cases, cold rooms, and hot food cabinets.
3. **Scales & Thermometer Calibration**: Record-keeping of calibration checks.
4. **In-store Packed Net Weight Checks**: Verifying packaging weights meet trade measurement standards.
5. **Food Temperature Log**: Core temperatures of prepared foods.

## 15. Acceptance Criteria
* [ ] **Manager Autonomy**: Managers can build and customize compliance logs without developers.
* [ ] **Modular Checklists**: Checklists can include mixed items: Tasks, Orders, and Compliance Logs.
* [ ] **Automated Assignment**: Roster assignments automatically map appropriate logs to shifts/days.
* [ ] **Dynamic UI Rendering**: Form builder settings automatically dictate the input fields rendered to staff.
* [ ] **Real-time Validation**: Out-of-bounds inputs instantly flag errors, block submission, and enforce corrective action notes.
* [ ] **Watertight Audit Trails**: Retain complete audit trails for every template edit and log submission.
* [ ] **Searchable Reports**: Reports must be searchable, filterable, and exportable (CSV/PDF).
