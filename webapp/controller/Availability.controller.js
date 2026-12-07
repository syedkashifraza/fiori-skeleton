sap.ui.define([
  "com/team/leavetracker/controller/BaseController",
  "com/team/leavetracker/model/teamData",
  "com/team/leavetracker/model/availability",
  "sap/ui/model/json/JSONModel",
  "sap/ui/core/format/DateFormat",
  "sap/ui/core/theming/Parameters",
  "sap/ui/unified/DateRange"
], function (BaseController, teamData, availability, JSONModel, DateFormat, Parameters, DateRange) {
  "use strict";

  var ALL = "all";
  // Calendar special-date types for risk days; their colours come from the theme (see _loadThemeColors).
  var RISK_TYPE = { Warning: "Type01", Error: "Type02" };
  var ISSUE_ICON = { Success: "sap-icon://sys-enter-2", Warning: "sap-icon://alert", Error: "sap-icon://error" };
  var TAB_COLOR = { Success: "Positive", Warning: "Critical", Error: "Negative" };
  var PENDING_SHOWN = 3;
  var LOOKAHEAD_DAYS = 120; // how far "comings and goings" searches for the next change
  var oFullDate = DateFormat.getDateInstance({ style: "full" });

  // Names in mA (memberId -> name) whose IDs are not in mB.
  function namesOnlyIn(mA, mB) {
    return Object.keys(mA).filter(function (id) {
      return !mB[id];
    }).map(function (id) {
      return mA[id];
    });
  }

  return BaseController.extend("com.team.leavetracker.controller.Availability", {
    onInit: function () {
      this._mColors = {};
      this.getView().setModel(new JSONModel({
        busy: false,
        date: availability.toIso(new Date()),
        tab: ALL,
        working: true,
        dateText: "",
        headline: "",
        issueText: "",
        issueState: "None",
        issueIcon: "",
        pendingText: "",
        periodText: "",
        changeLabel: "",
        backText: "",
        outText: "",
        pending: [],
        pendingLabel: "",
        pendingMore: "",
        nonWorkingText: "",
        specialDates: [],
        legend: [],
        tabsTitle: "",
        tabs: [],
        available: [],
        absent: [],
        availableHeader: "",
        absentHeader: "",
        availableNoData: ""
      }), "av");
      this._themeReady = this._loadThemeColors();
      this.getRouter().getRoute("availability").attachPatternMatched(this._onRouteMatched, this);
      this.getOwnerComponent().getEventBus().subscribe("user", "changed", this._reload, this);
    },

    onExit: function () {
      this.getOwnerComponent().getEventBus().unsubscribe("user", "changed", this._reload, this);
    },

    // Risk-day colours follow the theme's semantic critical / negative colours.
    _loadThemeColors: function () {
      var aNames = ["sapCriticalColor", "sapNegativeColor"];
      return new Promise(function (resolve) {
        var vResult = Parameters.get({ name: aNames, callback: resolve });
        if (vResult !== undefined) {
          resolve(vResult);
        }
      }).then(function (mResult) {
        var mParams = mResult || {};
        this._mColors = { Warning: mParams.sapCriticalColor, Error: mParams.sapNegativeColor };
        this.getModel("av").setProperty("/legend", [
          { type: RISK_TYPE.Warning, color: this._mColors.Warning, text: this.getText("availability.legendAtMin") },
          { type: RISK_TYPE.Error, color: this._mColors.Error, text: this.getText("availability.legendBelowMin") }
        ]);
      }.bind(this));
    },

    _onRouteMatched: function (oEvent) {
      var sDate = oEvent.getParameter("arguments").date;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(sDate || "")) {
        sDate = availability.toIso(new Date());
      }
      this.getModel("av").setProperty("/date", sDate);
      this._reload();
    },

    // Loads fresh data (leave may have changed elsewhere), then renders the selected day.
    _reload: function () {
      var oAv = this.getModel("av");
      oAv.setProperty("/busy", true);
      Promise.all([this.getOwnerComponent().whenUserReady(), this._themeReady]).then(function () {
        return teamData.load(this.getModel());
      }.bind(this)).then(function (oData) {
        this._oData = oData;
        this._sMarkedMonth = null; // data may have changed, so re-mark the calendar
        this._render();
      }.bind(this)).catch(this.showError.bind(this)).finally(function () {
        oAv.setProperty("/busy", false);
      });
    },

    _calcInput: function () {
      var oData = this._oData;
      return {
        members: oData.members,
        subgroups: oData.subgroups,
        requests: oData.requests,
        holidaySet: oData.holidaySet,
        countPending: !oData.team || oData.team.countPendingInConcurrency !== false
      };
    },

    _render: function () {
      var oAv = this.getModel("av");
      var sDate = oAv.getProperty("/date");
      var oDay = availability.dayAvailability(sDate, this._calcInput());
      this._oDay = oDay;

      // Keep the subgroup tab across days, unless that subgroup no longer exists.
      var sTab = oAv.getProperty("/tab");
      if (sTab !== ALL && !oDay.coverage.some(function (c) {
        return c.subgroup.ID === sTab;
      })) {
        oAv.setProperty("/tab", ALL);
      }

      var sDateText = oFullDate.format(availability.parseIso(sDate));
      oAv.setProperty("/dateText", sDateText);
      oAv.setProperty("/tabsTitle", this.getText("availability.whoIsIn", [sDateText]));
      oAv.setProperty("/working", oDay.working);
      oAv.setProperty("/nonWorkingText", this._nonWorkingText(sDate));

      this._renderHighlights(oDay);
      this._renderTabs(oDay);
      this._renderLists();
      this._syncCalendar(sDate);
    },

    // Headline, the worst coverage problem, and pending requests that could change the picture.
    _renderHighlights: function (oDay) {
      var oAv = this.getModel("av");
      var nIn = this._countIn(oDay.available);
      oAv.setProperty("/headline", this.getText("availability.headline", [nIn, this._oData.members.length]));

      var oWorst = oDay.coverage.filter(function (c) {
        return c.state === "Error";
      })[0] || oDay.coverage.filter(function (c) {
        return c.state === "Warning";
      })[0];
      if (oWorst) {
        oAv.setProperty("/issueText", this.getText(oWorst.state === "Error" ? "availability.belowMin" : "availability.atMin",
          [oWorst.subgroup.name, oWorst.available, oWorst.total, oWorst.minAvailable]));
        oAv.setProperty("/issueState", oWorst.state);
        oAv.setProperty("/issueIcon", ISSUE_ICON[oWorst.state]);
      } else {
        oAv.setProperty("/issueText", this.getText("availability.allCovered"));
        oAv.setProperty("/issueState", "Success");
        oAv.setProperty("/issueIcon", ISSUE_ICON.Success);
      }

      var nPending = oDay.absent.filter(function (a) {
        return a.pending;
      }).length;
      oAv.setProperty("/pendingText", nPending ? this.getText("availability.pending", [nPending]) : "");

      this._renderPeriod(oDay.date);
      this._renderChanges(oDay);
      this._renderPending(oDay.date);
    },

    _renderPeriod: function (sDate) {
      var oPeriod = this._oData.criticalPeriods.filter(function (p) {
        return p.startDate <= sDate && p.endDate >= sDate;
      })[0];
      this.getModel("av").setProperty("/periodText", oPeriod
        ? this.getText("availability.criticalPeriod", [oPeriod.name,
          this.formatter.dateRange.call(this, oPeriod.startDate, oPeriod.endDate)]) +
          (oPeriod.reason ? " · " + oPeriod.reason : "")
        : "");
    },

    // Finds the next working day on which the set of people out differs from the selected day,
    // and says who comes back and who goes out on it.
    _renderChanges: function (oDay) {
      var oAv = this.getModel("av");
      var oInput = this._calcInput();
      var fnOutIds = function (o) {
        var m = {};
        o.absent.forEach(function (a) {
          m[a.member.ID] = a.member.displayName;
        });
        return m;
      };
      var mToday = fnOutIds(oDay);
      var sNextWorking = null;
      var oChange = null;
      for (var i = 1; i <= LOOKAHEAD_DAYS && !oChange; i++) {
        var oNext = availability.dayAvailability(availability.addDays(oDay.date, i), oInput);
        if (!oNext.working) {
          continue;
        }
        sNextWorking = sNextWorking || oNext.date;
        var mNext = fnOutIds(oNext);
        var aBack = namesOnlyIn(mToday, mNext);
        var aOut = namesOnlyIn(mNext, mToday);
        if (aBack.length || aOut.length) {
          oChange = { date: oNext.date, back: aBack, out: aOut };
        }
      }

      if (!oChange) {
        oAv.setProperty("/changeLabel", this.getText("availability.noChanges"));
        oAv.setProperty("/backText", "");
        oAv.setProperty("/outText", "");
        return;
      }
      var sDay = this.formatter.shortDay(oChange.date);
      oAv.setProperty("/changeLabel", oChange.date === sNextWorking
        ? this.getText("availability.nextWorkingDay", [sDay])
        : this.getText("availability.noChangesUntil", [sDay]));
      oAv.setProperty("/backText", oChange.back.length
        ? this.getText("availability.back", [oChange.back.join(", ")]) : "");
      oAv.setProperty("/outText", oChange.out.length
        ? this.getText("availability.out", [oChange.out.join(", ")]) : "");
    },

    // Submitted requests covering the selected day (shown to managers only).
    _renderPending: function (sDate) {
      var oAv = this.getModel("av");
      var mMembers = {};
      this._oData.members.forEach(function (m) {
        mMembers[m.ID] = m;
      });
      var mTypes = {};
      this._oData.leaveTypes.forEach(function (t) {
        mTypes[t.code] = t;
      });
      var aPending = this._oData.requests.filter(function (r) {
        return r.status === "Submitted" && r.startDate <= sDate && r.endDate >= sDate && mMembers[r.member_ID];
      });
      oAv.setProperty("/pending", aPending.slice(0, PENDING_SHOWN).map(function (r) {
        return {
          id: r.ID,
          text: mMembers[r.member_ID].displayName + " · " + ((mTypes[r.type_code] || {}).name || "") + " · " +
            this.formatter.dateRange.call(this, r.startDate, r.endDate)
        };
      }.bind(this)));
      oAv.setProperty("/pendingLabel", this.getText("availability.pendingLabel", [aPending.length]));
      oAv.setProperty("/pendingMore", aPending.length > PENDING_SHOWN
        ? this.getText("availability.pendingMore", [aPending.length - PENDING_SHOWN]) : "");
    },

    // "All team" plus one tab per subgroup, each with its available / total count and coverage colour.
    _renderTabs: function (oDay) {
      var bWorking = oDay.working;
      var nTotal = this._oData.members.length;
      var aTabs = [{
        key: ALL,
        name: this.getText("availability.allTeam"),
        count: bWorking ? this._countIn(oDay.available) + " / " + nTotal : "",
        iconColor: "Default",
        tooltip: ""
      }];
      oDay.coverage.forEach(function (c) {
        aTabs.push({
          key: c.subgroup.ID,
          name: c.subgroup.name,
          count: bWorking ? c.available + " / " + c.total : "",
          iconColor: bWorking ? TAB_COLOR[c.state] : "Neutral",
          tooltip: this.getText("availability.needs", [c.minAvailable])
        });
      }.bind(this));
      this.getModel("av").setProperty("/tabs", aTabs);
    },

    // Fills the Available / Out lists for the selected day, filtered by the selected tab.
    _renderLists: function () {
      var oAv = this.getModel("av");
      var oDay = this._oDay;
      var oUser = this.getUser();
      var sTab = oAv.getProperty("/tab");
      var oCov = oDay.coverage.filter(function (c) {
        return c.subgroup.ID === sTab;
      })[0];
      var mIn = null;
      if (oCov) {
        mIn = {};
        oCov.subgroup.memberIds.forEach(function (id) {
          mIn[id] = true;
        });
      }
      var fnInTab = function (a) {
        return !mIn || mIn[a.member.ID];
      };
      var mTypes = {};
      this._oData.leaveTypes.forEach(function (t) {
        mTypes[t.code] = t;
      });

      var aAvailable = oDay.working ? oDay.available.filter(fnInTab) : [];
      var aAbsent = oDay.absent.filter(fnInTab);

      oAv.setProperty("/available", aAvailable.map(function (a) {
        return {
          name: a.member.displayName,
          info: a.halfDay ? this.getText("availability.halfDayIn") : "",
          infoState: a.halfDay ? "Warning" : "None"
        };
      }.bind(this)));

      oAv.setProperty("/absent", aAbsent.map(function (a) {
        var oType = mTypes[a.request.type_code] || {};
        var bShowType = oUser.isManager || oType.isPublic || a.member.ID === oUser.memberId;
        var aInfo = [];
        if (a.halfDay) {
          aInfo.push(this.getText("leave.halfDay"));
        }
        if (a.pending) {
          aInfo.push(this.getText("status.Submitted"));
        }
        return {
          name: a.member.displayName,
          type: (bShowType ? oType.name : this.getText("leaveType.out")) + " · " +
            this.formatter.dateRange.call(this, a.request.startDate, a.request.endDate),
          info: aInfo.join(", "),
          infoState: a.pending ? "Warning" : "None"
        };
      }.bind(this)));

      var nIn = this._countIn(aAvailable);
      if (oCov) {
        oAv.setProperty("/availableHeader", this.getText("availability.groupAvailableHeader",
          [oCov.subgroup.name, nIn, oCov.minAvailable]));
        oAv.setProperty("/absentHeader", this.getText("availability.groupAbsentHeader",
          [oCov.subgroup.name, aAbsent.length]));
      } else {
        oAv.setProperty("/availableHeader", this.getText("availability.availableHeader", [nIn]));
        oAv.setProperty("/absentHeader", this.getText("availability.absentHeader", [aAbsent.length]));
      }
      oAv.setProperty("/availableNoData", oDay.working
        ? this.getText("availability.nobodyIn")
        : this._nonWorkingText(oDay.date));
    },

    _countIn: function (aAvailable) {
      return aAvailable.reduce(function (n, a) {
        return n + (a.halfDay ? 0.5 : 1);
      }, 0);
    },

    // Selects the day in the calendar, shows its month, and marks the risk days and holidays of that month.
    _syncCalendar: function (sDate) {
      var oCalendar = this.byId("calendar");
      var oDate = availability.parseIso(sDate);
      oCalendar.removeAllSelectedDates();
      oCalendar.addSelectedDate(new DateRange({ startDate: oDate }));
      oCalendar.displayDate(oDate);
      this._markMonth(sDate.slice(0, 8) + "01");
    },

    _markMonth: function (sFirst) {
      if (!this._oData || this._sMarkedMonth === sFirst) {
        return;
      }
      this._sMarkedMonth = sFirst;
      var oInput = this._calcInput();
      var aSpecial = [];
      // The month grid also shows days of the neighbouring months, so cover about six weeks.
      for (var sDay = availability.addDays(sFirst, -7); sDay < availability.addDays(sFirst, 42);
        sDay = availability.addDays(sDay, 1)) {
        var oHoliday = this._holiday(sDay);
        if (oHoliday) {
          aSpecial.push({ date: availability.parseIso(sDay), type: "NonWorking",
            tooltip: this.getText("availability.holiday", [oHoliday.name]) });
          continue;
        }
        var oDay = availability.dayAvailability(sDay, oInput);
        if (!oDay.working || !oDay.atRisk) {
          continue;
        }
        var sState = oDay.coverage.some(function (c) {
          return c.state === "Error";
        }) ? "Error" : "Warning";
        aSpecial.push({
          date: availability.parseIso(sDay),
          type: RISK_TYPE[sState],
          color: this._mColors[sState],
          tooltip: oDay.coverage.filter(function (c) {
            return c.state !== "Success";
          }).map(function (c) {
            return c.subgroup.name + ": " + c.available + " / " + c.total;
          }).join(", ")
        });
      }
      this.getModel("av").setProperty("/specialDates", aSpecial);
    },

    _holiday: function (sDate) {
      return this._oData && this._oData.holidays.filter(function (h) {
        return h.date === sDate;
      })[0];
    },

    _nonWorkingText: function (sDate) {
      var oHoliday = this._holiday(sDate);
      return oHoliday
        ? this.getText("availability.holiday", [oHoliday.name])
        : this.getText("availability.weekend");
    },

    _go: function (sDate) {
      this.navTo("availability", { date: sDate }, true);
    },

    onCalendarSelect: function (oEvent) {
      var oRange = oEvent.getSource().getSelectedDates()[0];
      if (oRange && oRange.getStartDate()) {
        this._go(availability.toIso(oRange.getStartDate()));
      }
    },

    // Paging the calendar to another month marks that month's risk days.
    onCalendarStartDateChange: function (oEvent) {
      var oStart = oEvent.getSource().getStartDate();
      if (oStart) {
        this._markMonth(availability.toIso(oStart).slice(0, 8) + "01");
      }
    },

    onTabSelect: function () {
      // selectedKey is two-way bound, so /tab already holds the new key.
      this._renderLists();
    },

    onPendingPress: function (oEvent) {
      this.navTo("approvalDetail", { id: oEvent.getSource().data("id") });
    },

    onAllPendingPress: function () {
      this.navTo("approvals");
    },

    onToday: function () {
      this._go(availability.toIso(new Date()));
    }
  });
});
