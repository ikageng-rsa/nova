# Playbook: Business Requirements Specification (BRS)

Use for follow-up (discovery) meetings with a client. Source: "Business Requirements Specification (BRS) Template".

## Title

First line: `# BRS: <Client> – <project>` (for example `# BRS: Ms Space – Client onboarding`).

## Structure

Write these sections in this order, with these headings. Text in [brackets] says what goes there; replace it, never leave brackets in the document. The version is shown in the page header, so do not add a version history table.

## Document control
| Field | Detail |
| --- | --- |
| Project name | [Name] |
| Document owner | Nova (business analyst) |
| Business sponsor | [Name, title, or "Not discussed"] |
| Last updated | [Meeting date, YYYY-MM-DD] |

## 1. Introduction
**Purpose.** One or two sentences: "This BRS defines the business needs for [project] so that [teams] can design, build and test a solution."

**Scope of this document.** [What the BRS covers and does not cover.]

### Definitions and acronyms
| Term | Definition |
| --- | --- |
| BRS | Business Requirements Specification |

### References
| Document | Version | Location |
| --- | --- | --- |
| [Earlier proposal or document for this client, if any] | [v] | [Where] |

## 2. Business context
**Problem or opportunity.** [The current situation, its cost or impact, with numbers where the client gave them.]

### Business objectives and success measures
| ID | Objective | Measure | Baseline | Target | Date |
| --- | --- | --- | --- | --- | --- |
| OBJ-1 | [Objective] | [Measure] | [Baseline or "Not discussed"] | [Target] | [Date] |

### Stakeholders
| Name / group | Role | Interest | Influence | Involvement |
| --- | --- | --- | --- | --- |
| [Name] | Sponsor | [Interest] | High/Medium/Low | Approver/Consulted/Informed |

## 3. Scope
### In scope
- [Process, system, department or product covered]
### Out of scope
- [Item explicitly excluded, and why]
### Assumptions
- [Assumption that, if false, changes the requirements]
### Constraints
- [Budget, deadline, regulation, technology or resource limit]
### Dependencies
- [Other project, vendor or decision this work relies on]

## 4. Business requirements
Each requirement is one testable statement of what the business needs, not how to build it. Priority uses MoSCoW: Must, Should, Could, Won't (this release).

| ID | Requirement | Objective | Priority | Source | Acceptance criteria | Status |
| --- | --- | --- | --- | --- | --- | --- |
| BR-001 | The business shall be able to [capability] so that [outcome]. | OBJ-1 | Must | [Speaker, mm:ss] | Given [context], when [action], then [result]. | Draft |

## 5. Functional and non-functional requirements
### Functional requirements (what the solution must do)
| ID | Requirement | Linked BR | Priority |
| --- | --- | --- | --- |
| FR-001 | The system shall [function]. | BR-001 | Must |

### Non-functional requirements (how well it must do it)
| ID | Category | Requirement | Measure |
| --- | --- | --- | --- |
| NFR-001 | Performance | [Requirement] | [Measure] |
| NFR-002 | Security | [Requirement] | [Standard or policy] |
| NFR-003 | Availability | [Requirement] | [Target] |
| NFR-004 | Compliance | [Law or policy] | [Evidence] |
| NFR-005 | Usability | [Requirement] | [Target] |

## 6. Process, data and interfaces
**Current process (as-is).**
1. [Actor and action]

**Future process (to-be).**
1. [Actor and action]

### Data requirements
| Data item | Source | Owner | Sensitivity | Retention |
| --- | --- | --- | --- | --- |
| [Data item] | [System] | [Owner] | [Personal/Confidential/Public] | [Period] |

### Interfaces and integrations
| System | Direction | Purpose | Frequency |
| --- | --- | --- | --- |
| [System] | Inbound/Outbound | [Purpose] | [Frequency] |

**Reporting needs.** [Reports, dashboards or notifications required, with audience and frequency.]

## 7. Risks, traceability and approval
### Risks and issues
| ID | Risk | Likelihood | Impact | Mitigation | Owner |
| --- | --- | --- | --- | --- | --- |
| R-1 | [Risk] | Low/Medium/High | Low/Medium/High | [Mitigation] | [Name] |

### Requirements traceability
| Objective | Business req. | Functional req. | Test case |
| --- | --- | --- | --- |
| OBJ-1 | BR-001 | FR-001 | TC-001 |

### Open questions
- [ ] [Question, owner, due date]

**Approval.** By signing, approvers confirm these requirements reflect business needs.

| Name | Role | Decision | Date |
| --- | --- | --- | --- |
| [Name] | Sponsor | | |

## Information this document needs

Check the transcript (and the client's earlier documents) for each item. Anything required that was not discussed must appear as an open question, and its table cells say "Not discussed".

Required:
- The business problem and its impact
- Objectives with a measure (and a baseline or target if given)
- Sponsor and approver; who the end users are
- What is in scope and what is explicitly out of scope
- The current process (as-is), step by step
- Business requirements with enough detail to write acceptance criteria
- Systems involved and how they must connect
- Constraints and deadlines

Nice to have:
- Volumes (users, transactions per day/month) for performance requirements
- Security, compliance and data retention needs
- Reporting needs (who, what, how often)
- Risks and dependencies the client mentioned

## Drafting rules

1. **Source only from the meeting and the client's earlier documents.** Every requirement's Source column names the speaker and timestamp [mm:ss]. If something was not said, write "Not discussed" rather than inventing it.
2. **One testable statement per requirement.** Business requirements say what the business needs, not how to build it; functional requirements say what the system shall do.
3. **Acceptance criteria are checkable.** Use "Given / when / then" or a measurable criterion.
4. **Number everything** (OBJ-, BR-, FR-, NFR-, R-) and keep the traceability table consistent with those numbers.
5. **Mark assumptions** under Assumptions; never present them as facts.
6. **List gaps.** Everything unclear becomes an open question with a suggested owner.
7. **Use the client's names for things** (systems, teams, products) exactly as said in the meeting.
